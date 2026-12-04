"use strict";

const db = require("../database/automationDb");
const operationService = require("./operationService");
const operationSettlementService = require("./operationSettlementService");

const ESTADOS_PAGAMENTO_AUTORIZADOS = new Set([
    "CONFIRMADO_MANUALMENTE",
    "CONFIRMADO_AUTOMATICAMENTE",
    "RESERVA_CARTEIRA_PENDENTE"
]);

function normalizarDestinoVodacom(valor) {
    let numero = String(valor || "").replace(/\D/g, "");
    if (numero.startsWith("258") && numero.length === 12) numero = numero.slice(3);
    if (!/^(84|85)\d{7}$/.test(numero)) return null;
    return numero;
}

function classificarEstadoFulfillment(estadoOperacao, subestados = []) {
    const estados = [estadoOperacao, ...(Array.isArray(subestados) ? subestados : [])]
        .filter(Boolean);
    if (!estados.length) return "EM_PROCESSAMENTO";
    if (estados.includes("PENDENTE_REVISAO")) return "PENDENTE_REVISAO";
    if (estados.includes("FALHOU")) return "FALHOU";
    if (estados.every(estado => estado === "CONCLUIDA")) return "CONCLUIDO";
    if (estados.includes("PENDENTE")) return "AGUARDANDO_RECURSOS";
    if (estados.some(estado => ["AGUARDANDO_EXECUCAO", "EXECUTANDO"].includes(estado))) {
        return "EM_PROCESSAMENTO";
    }
    return "EM_PROCESSAMENTO";
}

function operacoesVinculadasAoPedido(order) {
    const tenantId = order?.tenantId;
    const orderId = String(order?.id || "");
    if (!tenantId || !orderId) return [];

    let parent = Object.values(db.pedidos || {}).find(pedido =>
        pedido.tenantId === tenantId && pedido.externalOrderId === orderId
    );
    // Compatibilidade com pedidos grandes antigos, anteriores ao externalOrderId:
    // a primeira operação guarda pedidoId, que permite recuperar todas as partes.
    if (!parent && order.operationId) {
        const primeiraOperacao = db.operations[order.operationId];
        const pedidoIdLegado = primeiraOperacao?.pedidoId;
        const candidato = pedidoIdLegado ? db.pedidos[pedidoIdLegado] : null;
        if (candidato && candidato.tenantId === tenantId) parent = candidato;
    }
    const ids = [
        ...(Array.isArray(parent?.subOps) ? parent.subOps : []),
        ...(Array.isArray(order.operationIds) ? order.operationIds : []),
        ...(order.operationId ? [order.operationId] : [])
    ];
    const unique = [...new Set(ids)];
    const linked = unique.map(id => db.operations[id]).filter(operation =>
        operation && operation.tenantId === tenantId
    );
    // Se o pedido conhece IDs explícitos, todos têm de existir. Nunca
    // classificar como concluído usando apenas as suboperações sobreviventes.
    if (unique.length && linked.length !== unique.length) return null;
    if (linked.length) return linked;

    return Object.values(db.operations || {}).filter(operation =>
        operation.tenantId === tenantId && operation.externalOrderId === orderId
    );
}

/**
 * Recalcula o estado de fulfillment a partir das operações persistidas.
 * É chamado nas leituras de pedidos do Tenant/Master e na recuperação de
 * pedidos que ficaram PROCESSANDO após uma interrupção do processo.
 */
function sincronizarPagamentoCarteira(order, operacoes) {
    if (order.pagamentoMetodo?.tipo !== "CARTEIRA_INTERNA") return { ok: true, mudou: false };
    const esperado = Math.round(Number(order.totalMT) * 100);
    const operation = (operacoes || []).find(item => item?.financialRequired === true &&
        item.financialCustomerId === order.customerId && item.financialAmountCentavos === esperado);
    if (!operation || !Number.isSafeInteger(esperado) || esperado <= 0) {
        return { ok: false, error: "A operação não apresenta os dados financeiros internos esperados.", code: "WALLET_RESERVATION_METADATA_INVALID" };
    }
    const financialOperationId = operation.financialOperationId || operation.pedidoId || operation.id;
    const reserva = operationSettlementService.obterLedger().obterReserva({ tenantId: order.tenantId, operationId: financialOperationId });
    if (!reserva || reserva.customerId !== order.customerId || reserva.valorCentavos !== esperado) {
        return { ok: false, error: "O ledger não confirma uma reserva correspondente ao cliente e valor do pedido.", code: "WALLET_RESERVATION_NOT_CONFIRMED" };
    }
    const agora = Date.now();
    if (reserva.estado === "LIBERTADA") {
        const mudou = order.pagamentoEstado !== "SALDO_CARTEIRA_LIBERTADO" || order.estado !== "PAGAMENTO_LIBERTADO";
        order.pagamentoEstado = "SALDO_CARTEIRA_LIBERTADO";
        order.estado = "PAGAMENTO_LIBERTADO";
        order.revisaoPagamento = { decisao: "LIBERTADO", por: "CARTEIRA_INTERNA", emMs: agora, valorCentavos: esperado, financialOperationId };
        return { ok: true, mudou };
    }
    if (!["ATIVA", "CAPTURADA"].includes(reserva.estado)) {
        return { ok: false, error: "O estado da reserva financeira não permite confirmar o pagamento.", code: "WALLET_RESERVATION_STATE_INVALID" };
    }
    const mudou = order.pagamentoEstado !== "CONFIRMADO_AUTOMATICAMENTE" || order.estado !== "PAGO";
    order.pagamentoEstado = "CONFIRMADO_AUTOMATICAMENTE";
    order.estado = "PAGO";
    order.revisaoPagamento = { decisao: "CONFIRMADO", por: "CARTEIRA_INTERNA",
        emMs: order.revisaoPagamento?.emMs || agora, valorCentavos: esperado,
        financialOperationId, reservationEntryId: reserva.entryId };
    return { ok: true, mudou };
}

function sincronizarEstadoPedido(order) {
    // Este estado exige decisão humana; uma leitura de operação não o elimina.
    if (order.fulfillmentStatus === "REVISAO_NECESSARIA") return false;
    const operacoes = operacoesVinculadasAoPedido(order);
    if (operacoes === null) {
        if (order.fulfillmentStatus === "REVISAO_NECESSARIA" &&
            order.fulfillmentError === "Uma ou mais suboperações associadas ao pedido não existem na base operacional.") {
            return false;
        }
        const anterior = order.fulfillmentStatus || null;
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = "Uma ou mais suboperações associadas ao pedido não existem na base operacional.";
        order.fulfillmentUpdatedAtMs = Date.now();
        order.atualizadoEmMs = Date.now();
        db.auditar?.({
            tenantId: order.tenantId,
            acao: "ORDER_FULFILLMENT_INCOMPLETE_OPERATIONS",
            orderId: order.id,
            estadoAnterior: anterior
        });
        return true;
    }
    if (!operacoes.length) return false;

    const pagamentoCarteira = sincronizarPagamentoCarteira(order, operacoes);
    if (!pagamentoCarteira.ok) {
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = pagamentoCarteira.error;
        order.fulfillmentUpdatedAtMs = Date.now();
        order.atualizadoEmMs = Date.now();
        db.auditar?.({ tenantId: order.tenantId, acao: "WALLET_PAYMENT_RESERVATION_REVIEW", orderId: order.id, code: pagamentoCarteira.code });
        return true;
    }

    const ids = operacoes.map(operation => operation.id);
    const estadoAtual = order.fulfillmentStatus;
    const novoEstado = classificarEstadoFulfillment(
        operacoes[0].estado,
        operacoes.slice(1).map(operation => operation.estado)
    );
    const mudou = pagamentoCarteira.mudou || estadoAtual !== novoEstado ||
        !Array.isArray(order.operationIds) ||
        order.operationIds.length !== ids.length ||
        ids.some(id => !order.operationIds.includes(id));

    order.operationId = order.operationId || ids[0];
    order.operationIds = ids;
    if (!mudou) return false;

    order.fulfillmentStatus = novoEstado;
    order.fulfillmentUpdatedAtMs = Date.now();
    order.atualizadoEmMs = Date.now();
    if (novoEstado === "CONCLUIDO") {
        order.fulfillmentCompletedAtMs ||= Date.now();
        order.fulfillmentError = null;
    } else if (novoEstado === "FALHOU") {
        order.fulfillmentFailedAtMs ||= Date.now();
    }
    db.auditar?.({
        tenantId: order.tenantId,
        acao: "ORDER_FULFILLMENT_STATE_SYNC",
        orderId: order.id,
        operationIds: ids,
        estadoAnterior: estadoAtual || null,
        estadoNovo: novoEstado
    });
    return true;
}

function calcularMegas(order) {
    if (!Array.isArray(order.items) || order.items.length === 0 || order.items.length > 20) {
        return { error: "O pedido não contém uma lista válida de pacotes de Internet." };
    }

    const validadeFixa = { DIARIO: 1, SEMANAL: 7, MENSAL: 30 };
    const pacotesSnapshot = [];
    let total = 0;

    for (const item of order.items) {
        const mb = Number(item.quantidadeMB);
        const quantidade = Number(item.quantity);
        if (!Number.isSafeInteger(mb) || mb < 100 ||
            !Number.isSafeInteger(quantidade) || quantidade < 1 || quantidade > 99) {
            return { error: "Um pacote não tem quantidade de megas válida para transferência." };
        }

        const categoria = String(item.categoria || "NAO_DEFINIDA").trim().toUpperCase();
        const validadeDias = item.validadeDias == null ? null : Number(item.validadeDias);
        if (Object.prototype.hasOwnProperty.call(validadeFixa, categoria)) {
            if (validadeDias !== validadeFixa[categoria]) {
                return { error: `A validade do pacote ${categoria} não corresponde à validade comercial definida.` };
            }
        } else if (categoria === "PERSONALIZADO") {
            if (!Number.isSafeInteger(validadeDias) || validadeDias < 1 || validadeDias > 365) {
                return { error: "Pacote PERSONALIZADO sem validade explícita entre 1 e 365 dias." };
            }
        } else if (categoria === "NAO_DEFINIDA") {
            if (validadeDias !== null) {
                return { error: "Pacote NAO_DEFINIDA não pode conter uma validade implícita." };
            }
        } else {
            return { error: "Categoria de pacote não reconhecida. O pedido exige revisão antes do fulfillment." };
        }

        const precoUnitarioMT = Number(item.precoUnitarioMT);
        const totalMT = Number(item.totalMT);
        pacotesSnapshot.push({
            productId: item.productId ? String(item.productId).slice(0, 100) : null,
            nome: String(item.nome || "Pacote sem nome").slice(0, 100),
            quantidadeMB: mb,
            categoria,
            validadeDias,
            quantity: quantidade,
            precoUnitarioMT: Number.isFinite(precoUnitarioMT) ? precoUnitarioMT : null,
            totalMT: Number.isFinite(totalMT) ? totalMT : null
        });

        total += mb * quantidade;
        if (!Number.isSafeInteger(total) || total > 204800) {
            return { error: "O pedido excede o limite operacional de 204800 MB." };
        }
    }

    return { megas: total, pacotesSnapshot };
}

/**
 * Cria a operação telecom apenas a partir de um pedido cuja confirmação de
 * pagamento foi registada pelo Backend. A trava PROCESSANDO é persistida
 * antes de criar tarefas; após reinício, um estado incerto não é repetido.
 */
function cumprirPedidoPago(orderId, tenantId) {
    const order = db.storeOrders?.[String(orderId || "")];
    if (!order || order.tenantId !== tenantId) {
        return { error: "Pedido não encontrado para este Tenant.", code: "ORDER_NOT_FOUND" };
    }

    if (!ESTADOS_PAGAMENTO_AUTORIZADOS.has(order.pagamentoEstado)) {
        return {
            error: "A transferência só pode ser criada depois da confirmação do pagamento.",
            code: "PAYMENT_NOT_CONFIRMED",
            status: 402
        };
    }

    const estadosJaCriados = new Set([
        "AGUARDANDO_RECURSOS",
        "EM_PROCESSAMENTO",
        "PENDENTE_REVISAO",
        "CONCLUIDO"
    ]);
    if (estadosJaCriados.has(order.fulfillmentStatus)) {
        return {
            ok: true,
            idempotente: true,
            fulfillmentStatus: order.fulfillmentStatus,
            operationId: order.operationId || null,
            operationIds: order.operationIds || []
        };
    }
    if (order.fulfillmentStatus === "PROCESSANDO") {
        // Se a operação foi persistida mas o processo caiu antes de ligar o
        // ID ao pedido comercial, recuperamos a ligação sem criar outra tarefa.
        if (sincronizarEstadoPedido(order)) {
            db.save();
            if (order.fulfillmentStatus === "REVISAO_NECESSARIA") {
                return {
                    error: order.fulfillmentError || "Não foi possível reconciliar as operações do pedido.",
                    code: "FULFILLMENT_RECOVERY_REQUIRED",
                    status: 409
                };
            }
            return {
                ok: true,
                idempotente: true,
                reconciliado: true,
                fulfillmentStatus: order.fulfillmentStatus,
                operationId: order.operationId || null,
                operationIds: order.operationIds || []
            };
        }

        // Sem operação persistida não repetimos às cegas. O caso fica visível
        // para revisão humana, evitando uma possível transferência duplicada.
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = "O processo foi interrompido durante a criação da operação e não existe registo telecom associado. Revisão manual obrigatória; não repetir automaticamente.";
        order.atualizadoEmMs = Date.now();
        db.auditar?.({
            tenantId,
            acao: "ORDER_FULFILLMENT_RECOVERY_REQUIRED",
            orderId: order.id,
            motivo: order.fulfillmentError
        });
        db.save();
        return {
            error: order.fulfillmentError,
            code: "FULFILLMENT_RECOVERY_REQUIRED",
            status: 409
        };
    }
    if (order.fulfillmentStatus === "REVISAO_NECESSARIA") {
        return {
            error: "O pedido exige revisão administrativa antes de qualquer nova tentativa.",
            code: "FULFILLMENT_REVIEW_REQUIRED",
            status: 409
        };
    }

    if (order.pagamentoMetodo?.tipo === "CARTEIRA_INTERNA" &&
        (!order.customerId || order.checkoutIdentityVerified !== true ||
         !Number.isSafeInteger(Math.round(Number(order.totalMT) * 100)))) {
        return { error: "O pedido de carteira não tem identidade interna verificada ou valor financeiro válido.", code: "WALLET_CUSTOMER_IDENTITY_INVALID", status: 409 };
    }

    // Novos pedidos guardam o destino separadamente do contacto do cliente.
    // Pedidos antigos continuam compatíveis: telefone era o destino no modelo anterior.
    const destino = normalizarDestinoVodacom(order.destino || order.telefone);
    if (!destino) {
        return { error: "O destino não é um número Vodacom 84/85 válido.", code: "INVALID_VODACOM_DESTINATION" };
    }

    const calculo = calcularMegas(order);
    if (calculo.error) {
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = calculo.error;
        order.atualizadoEmMs = Date.now();
        db.auditar?.({
            tenantId,
            acao: "ORDER_FULFILLMENT_BLOCKED",
            orderId: order.id,
            motivo: calculo.error
        });
        db.save();
        return { error: calculo.error, code: "INVALID_ORDER_PACKAGES" };
    }

    const tenant = db.tenants?.[tenantId];
    const deviceId = tenant?.deviceId;
    if (!deviceId) {
        return { error: "Tenant sem Android Agent associado.", code: "DEVICE_NOT_ASSOCIATED" };
    }

    order.fulfillmentStatus = "PROCESSANDO";
    order.fulfillmentStartedAtMs = Date.now();
    order.fulfillmentError = null;
    order.atualizadoEmMs = Date.now();
    db.save();

    let result;
    try {
        order.fulfillmentPacotesSnapshot = calculo.pacotesSnapshot.map(item => ({ ...item }));
        result = operationService.criarPedido(
            tenantId,
            deviceId,
            calculo.megas,
            destino,
            {
                externalOrderId: order.id,
                paymentReference: order.revisaoPagamento?.referencia || null,
                paymentOperator: order.pagamentoMetodo?.tipo || null,
                origem: "STOREFRONT",
                pacotesSnapshot: calculo.pacotesSnapshot,
                financiamento: order.pagamentoMetodo?.tipo === "CARTEIRA_INTERNA"
                    ? { tipo: "CARTEIRA_INTERNA", customerId: order.customerId, valorCentavos: Math.round(Number(order.totalMT) * 100) }
                    : null
            }
        );
    } catch (error) {
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = "Erro interno ao criar a operação. Revisão manual obrigatória; não repetir automaticamente.";
        order.atualizadoEmMs = Date.now();
        db.auditar?.({
            tenantId,
            acao: "ORDER_FULFILLMENT_ERROR",
            orderId: order.id,
            error: String(error?.message || error).slice(0, 200)
        });
        db.save();
        return {
            error: order.fulfillmentError,
            code: "FULFILLMENT_INTERNAL_ERROR"
        };
    }

    if (!result || result.error) {
        order.fulfillmentStatus = "REVISAO_NECESSARIA";
        order.fulfillmentError = String(result?.error || "Não foi possível criar a operação.");
        order.atualizadoEmMs = Date.now();
        db.auditar?.({
            tenantId,
            acao: "ORDER_FULFILLMENT_REJECTED",
            orderId: order.id,
            motivo: order.fulfillmentError
        });
        db.save();
        return {
            error: order.fulfillmentError,
            code: "FULFILLMENT_REJECTED"
        };
    }

    const operation = result.operacao || null;
    const pedido = result.pedido || null;
    const operationIds = pedido?.suboperacoes?.map(item => item.id).filter(Boolean) ||
        (operation?.id ? [operation.id] : []);

    order.operationId = operation?.id || operationIds[0] || null;
    order.operationIds = operationIds;
    const operacoesVinculadas = operacoesVinculadasAoPedido(order);
    if (order.pagamentoMetodo?.tipo === "CARTEIRA_INTERNA") {
        const pagamentoCarteira = operacoesVinculadas && sincronizarPagamentoCarteira(order, operacoesVinculadas);
        if (!pagamentoCarteira?.ok) {
            order.fulfillmentStatus = "REVISAO_NECESSARIA";
            order.fulfillmentError = pagamentoCarteira?.error || "Não foi possível reconciliar a reserva financeira após criar a operação.";
            order.fulfillmentUpdatedAtMs = Date.now();
            order.atualizadoEmMs = Date.now();
            db.auditar?.({ tenantId, acao: "WALLET_PAYMENT_RESERVATION_REVIEW", orderId: order.id, code: pagamentoCarteira?.code || "WALLET_RESERVATION_NOT_CONFIRMED" });
            db.save();
            return { error: order.fulfillmentError, code: pagamentoCarteira?.code || "WALLET_RESERVATION_NOT_CONFIRMED", status: 409 };
        }
    }
    const estadosSuboperacoes = pedido?.suboperacoes?.map(item => item.estado) || [];
    order.fulfillmentStatus = classificarEstadoFulfillment(operation?.estado, estadosSuboperacoes);
    order.fulfillmentStartedAtMs ||= Date.now();
    order.fulfillmentUpdatedAtMs = Date.now();
    order.fulfillmentError = null;
    order.atualizadoEmMs = Date.now();
    db.auditar?.({
        tenantId,
        acao: "ORDER_FULFILLMENT_CREATED",
        orderId: order.id,
        operationId: order.operationId,
        operationIds,
        megas: calculo.megas,
        destino
    });
    db.save();

    return {
        ok: true,
        idempotente: false,
        fulfillmentStatus: order.fulfillmentStatus,
        operationId: order.operationId,
        operationIds,
        operacao: operation,
        pedido
    };
}

module.exports = {
    cumprirPedidoPago,
    normalizarDestinoVodacom,
    calcularMegas,
    classificarEstadoFulfillment,
    sincronizarEstadoPedido
};
