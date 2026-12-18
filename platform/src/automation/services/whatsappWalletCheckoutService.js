"use strict";

const crypto = require("crypto");
const db = require("../database/automationDb");
const customerIdentityService = require("./customerIdentityService");
const tenantService = require("./tenantService");
const storefrontService = require("./storefrontService");
const operationService = require("./operationService");
const walletService = require("./walletService");
const orderFulfillmentService = require("./orderFulfillmentService");

function dinheiroCentavos(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const cents = Math.round(amount * 100);
    return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/**
 * Compra WhatsApp com carteira. O cliente é identificado pelo JID autenticado
 * e pela relação já existente com o Tenant; nunca recebe customerId/tenantId
 * a partir do texto da mensagem. A reserva/captura/libertação fica a cargo do
 * financialGate e do operationSettlementService através do fulfillment.
 */
function processarCompraComCarteira({
    groupId,
    sender,
    pushName,
    destino,
    productId,
    idempotencyKey
} = {}) {
    const association = customerIdentityService.resolverTenantGrupo(groupId);
    if (!association?.ok) {
        return { ok: false, status: "GRUPO_NAO_ASSOCIADO", code: association?.code || "GROUP_NOT_LINKED" };
    }
    const tenantId = association.tenantId;
    const store = storefrontService.getStoreByTenant(tenantId);
    if (!store) return { ok: false, status: "LOJA_NAO_CONFIGURADA", code: "STORE_NOT_CONFIGURED" };

    const product = storefrontService.listarProdutos(tenantId, false)
        .find(item => item.id === String(productId || "") && item.ativo === true);
    if (!product) return { ok: false, status: "PACOTE_INDISPONIVEL", code: "PACKAGE_NOT_AVAILABLE" };

    const destination = String(destino || "").replace(/\D/g, "");
    const local = destination.startsWith("258") && destination.length === 12
        ? destination.slice(3)
        : destination;
    if (!/^(84|85)\d{7}$/.test(local)) {
        return { ok: false, status: "DESTINO_INVALIDO", code: "INVALID_VODACOM_DESTINATION" };
    }

    const contact = customerIdentityService.registarContacto(sender, pushName, false);
    if (!contact?.ok) return { ok: false, status: "CARTEIRA_NAO_ASSOCIADA", code: "CUSTOMER_IDENTITY_INVALID" };
    const customerId = contact.cliente.id;
    const wallet = walletService.consultarCarteira(tenantId, customerId);
    if (wallet?.code === "CUSTOMER_NOT_LINKED") {
        return { ok: false, status: "CARTEIRA_NAO_ASSOCIADA", code: "CUSTOMER_NOT_LINKED" };
    }
    if (!wallet?.ok) {
        return { ok: false, status: "ERRO_CARTEIRA", code: wallet?.code || "WALLET_UNAVAILABLE", error: wallet?.error || "Não foi possível consultar a carteira." };
    }

    const costCentavos = dinheiroCentavos(product.precoMT);
    if (costCentavos === null) return { ok: false, status: "PRECO_INVALIDO", code: "ORDER_AMOUNT_INVALID" };
    const availableBefore = Number(wallet.saldo?.disponivelCentavos || 0);
    if (availableBefore < costCentavos) {
        return {
            ok: false,
            status: "SALDO_INSUFICIENTE",
            code: "WALLET_INSUFFICIENT_FUNDS",
            saldoCentavos: availableBefore,
            custoCentavos: costCentavos,
            faltaCentavos: costCentavos - availableBefore
        };
    }

    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device) return { ok: false, status: "INDISPONIVEL", code: "DEVICE_NOT_ASSOCIATED", error: "O Tenant não tem Android Agent associado." };
    const capacity = operationService.preverDisponibilidade(tenantId, device.id, Number(product.quantidadeMB), local);
    if (!capacity.disponivel) {
        return { ok: false, status: "INDISPONIVEL", code: capacity.codigo || "CAPACITY_UNAVAILABLE", error: capacity.motivo };
    }

    const key = String(idempotencyKey || "").trim();
    if (key.length < 8 || key.length > 120) {
        return { ok: false, status: "ERRO_IDEMPOTENCIA", code: "IDEMPOTENCY_KEY_INVALID" };
    }
    db.storeOrders ||= {};
    const existing = Object.values(db.storeOrders).find(order =>
        order.tenantId === tenantId && order.idempotencyKey === key
    );
    if (existing) {
        const same = existing.customerId === customerId &&
            String(existing.destino || existing.telefone || "").replace(/\D/g, "").endsWith(local) &&
            Array.isArray(existing.items) &&
            existing.items.length === 1 &&
            existing.items[0].productId === product.id;
        if (!same) return { ok: false, status: "CONFLITO", code: "IDEMPOTENCY_CONFLICT" };
        const resumed = orderFulfillmentService.cumprirPedidoPago(existing.id, tenantId);
        if (resumed?.error) return { ok: false, status: "REVISAO_NECESSARIA", code: resumed.code || "FULFILLMENT_FAILED", error: resumed.error, orderId: existing.id };
        const currentWallet = walletService.consultarCarteira(tenantId, customerId);
        return {
            ok: true, status: resumed.fulfillmentStatus || "EM_PROCESSAMENTO",
            idempotente: true, orderId: existing.id, operationIds: resumed.operationIds || [],
            saldo: currentWallet.saldo
        };
    }

    const now = Date.now();
    const orderId = "WA-WALLET-" + crypto.randomBytes(12).toString("hex").toUpperCase();
    const reference = "UX-WA-" + crypto.randomBytes(5).toString("hex").toUpperCase();
    const order = {
        id: orderId,
        reference,
        tenantId,
        storefrontId: store.id,
        storeSlug: store.slug,
        nome: String(pushName || wallet.nome || "Cliente").slice(0, 100),
        telefone: local,
        destino: local,
        items: [{
            productId: product.id,
            nome: product.nome,
            quantidadeMB: Number(product.quantidadeMB),
            categoria: product.categoria || "NAO_DEFINIDA",
            validadeDias: product.validadeDias ?? null,
            precoUnitarioMT: Number(product.precoMT),
            quantity: 1,
            totalMT: Number(product.precoMT)
        }],
        totalMT: Number(product.precoMT),
        customerId,
        checkoutIdentityVerified: true,
        pagamentoMetodo: {
            id: "WA-CARTEIRA-INTERNA",
            tipo: "CARTEIRA_INTERNA",
            nome: "Carteira URSINHO"
        },
        estado: "PAGO",
        pagamentoEstado: "RESERVA_CARTEIRA_PENDENTE",
        idempotencyKey: key,
        criadoEmMs: now,
        atualizadoEmMs: now,
        revisaoPagamento: {
            decisao: "CARTEIRA",
            motivo: "Compra iniciada pelo cliente no WhatsApp; saldo validado pelo ledger.",
            referencia: reference,
            por: "WHATSAPP:" + String(sender).slice(0, 80),
            emMs: now
        }
    };
    db.storeOrders[orderId] = order;
    db.auditar?.({
        tenantId, customerId, acao: "WHATSAPP_WALLET_ORDER_CREATED",
        orderId, productId: product.id, valorCentavos: costCentavos
    });
    db.save();

    const fulfillment = orderFulfillmentService.cumprirPedidoPago(orderId, tenantId);
    if (fulfillment?.error) {
        const currentWallet = walletService.consultarCarteira(tenantId, customerId);
        return {
            ok: false,
            status: "REVISAO_NECESSARIA",
            code: fulfillment.code || "FULFILLMENT_FAILED",
            error: fulfillment.error,
            orderId,
            saldo: currentWallet?.saldo || wallet.saldo
        };
    }

    const currentWallet = walletService.consultarCarteira(tenantId, customerId);
    return {
        ok: true,
        status: fulfillment.fulfillmentStatus || "EM_PROCESSAMENTO",
        orderId,
        reference,
        operationIds: fulfillment.operationIds || [],
        idempotente: false,
        saldoAnteriorCentavos: availableBefore,
        custoCentavos: costCentavos,
        saldo: currentWallet?.saldo || wallet.saldo
    };
}

module.exports = { processarCompraComCarteira };
