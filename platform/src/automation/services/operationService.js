const crypto = require("crypto");
const db = require("../database/automationDb");
const simTelemetryService = require("./simTelemetryService");
const tenantService = require("./tenantService");
const financialGate = require("./financialGate");
const operationSettlementService = require("./operationSettlementService");

const LIMITE_DIARIO_PADRAO = 10;
const MEGAS_MIN = 100;
const MEGAS_MAX = 10240;
const LEASE_DURACAO_MS = 5 * 60 * 1000;

// Teto de um pedido principal (dividido em suboperações de até MEGAS_MAX).
const PEDIDO_MAX_MB =
    Number.isInteger(Number(process.env.PEDIDO_MAX_MB)) && Number(process.env.PEDIDO_MAX_MB) >= MEGAS_MAX
        ? Number(process.env.PEDIDO_MAX_MB)
        : 204800;

function genId(prefixo) {
    return `${prefixo}-${crypto.randomBytes(16).toString("hex").toUpperCase()}`;
}

function adicionarHistorico(op, estado, agora, detalhe) {
    if (!Array.isArray(op.historico)) op.historico = [];
    const item = { estado, emMs: agora };
    if (detalhe) item.detalhe = detalhe;
    op.historico.push(item);
}

function validarPedido(tenantId, deviceId, megas, destino, opcoes = {}) {
    const maxMegas = opcoes.maxMegas || MEGAS_MAX;
    if (!tenantId || typeof tenantId !== "string") return "tenantId inválido.";

    const tenant = db.tenants[tenantId];
    if (!tenant) return "Tenant não encontrado.";
    if (tenant.ativo === false) return "Tenant está desativado.";

    const device = deviceId ? db.devices[deviceId] : null;
    if (!device || device.tenantId !== tenantId || device.autorizado === false) {
        return "Nenhum Device autorizado está associado a este Tenant.";
    }
    if (tenant.deviceId !== deviceId) {
        return "O Device indicado já não é o dispositivo actualmente associado a este Tenant.";
    }

    const licenca = tenant.licencaId ? db.licenseCodes[tenant.licencaId] : null;
    if (!licenca || licenca.estado !== "ATIVA") return "Licença do tenant não está ativa.";
    if (typeof licenca.expiraEmMs === "number" && Date.now() >= licenca.expiraEmMs) {
        licenca.estado = "EXPIRADA";
        db.save();
        return "Licença do tenant expirou.";
    }

    if (typeof megas !== "number" || !Number.isInteger(megas) || megas < MEGAS_MIN || megas > maxMegas) {
        return `Quantidade inválida. Use um valor inteiro entre ${MEGAS_MIN} e ${maxMegas} MB.`;
    }

    const destinoNumerico = String(destino || "").replace(/\D/g, "");
    const destinoLocal = destinoNumerico.startsWith("258") && destinoNumerico.length === 12
        ? destinoNumerico.slice(3)
        : destinoNumerico;
    // A transferência de megabytes publicada pela Vodacom é destinada
    // a números 84/85. Validar isto no preflight evita pedir pagamento para
    // números que o menu da operadora não aceita.
    if (!/^(84|85)\d{7}$/.test(destinoLocal)) {
        return "Número de destino inválido. A transferência Vodacom requer um número 84/85 com 9 dígitos.";
    }
    return null;
}

/**
 * Pré-verificação sem criar operação, reservar dados ou iniciar USSD.
 * É usada antes de apresentar as instruções de pagamento ao cliente.
 * A elegibilidade é novamente verificada após o pagamento confirmado.
 */
function preverDisponibilidade(tenantId, deviceId, megas, destino) {
    const erroValidacao = validarPedido(tenantId, deviceId, megas, destino);
    if (erroValidacao) {
        return { disponivel: false, codigo: "PEDIDO_INVALIDO", motivo: erroValidacao };
    }

    if (!execucaoPermitida()) {
        return {
            disponivel: false,
            codigo: "EXECUCAO_DESATIVADA",
            motivo: "As transferências automáticas estão temporariamente desativadas."
        };
    }

    if (!destinoPermitido(destino)) {
        return {
            disponivel: false,
            codigo: "DESTINO_NAO_AUTORIZADO",
            motivo: "O número de destino não está autorizado para esta fase de testes."
        };
    }

    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device || device.id !== deviceId || !device.autorizado || !device.online) {
        return {
            disponivel: false,
            codigo: "AGENT_OFFLINE",
            motivo: "O dispositivo Agent não está ligado e autenticado neste momento."
        };
    }

    const sim = simTelemetryService.escolherSimElegivel(
        tenantId,
        deviceId,
        megas,
        LIMITE_DIARIO_PADRAO
    );

    if (!sim) {
        return {
            disponivel: false,
            codigo: "SIM_MENSAL_NAO_ELEGIVEL",
            motivo: "Não existe SIM Vodacom com quota mensal transferível comprovada, telemetria recente e limite diário disponível."
        };
    }

    return {
        disponivel: true,
        codigo: "CAPACIDADE_CONFIRMADA",
        motivo: "Existe capacidade operacional neste momento. A elegibilidade será novamente verificada após a confirmação do pagamento."
    };
}

/**
 * Pré-verifica a capacidade de um pedido de várias partes antes de apresentar
 * instruções de pagamento. Não reserva quota nem cria operações; após o
 * pagamento, cada parte é novamente validada antes de receber tarefa.
 */
function preverDisponibilidadePedido(tenantId, deviceId, megas, destino) {
    const maxPedido = Math.min(PEDIDO_MAX_MB, 204800);
    const erroValidacao = validarPedido(tenantId, deviceId, megas, destino, {
        maxMegas: maxPedido
    });
    if (erroValidacao) {
        return { disponivel: false, codigo: "PEDIDO_INVALIDO", motivo: erroValidacao };
    }

    if (!execucaoPermitida()) {
        return {
            disponivel: false,
            codigo: "EXECUCAO_DESATIVADA",
            motivo: "As transferências automáticas estão temporariamente desactivadas."
        };
    }

    if (!destinoPermitido(destino)) {
        return {
            disponivel: false,
            codigo: "DESTINO_NAO_AUTORIZADO",
            motivo: "O número de destino não está autorizado para esta fase."
        };
    }

    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device || device.id !== deviceId || !device.autorizado || !device.online) {
        return {
            disponivel: false,
            codigo: "AGENT_OFFLINE",
            motivo: "O Android Agent não está ligado e autenticado neste momento."
        };
    }

    const partes = megas <= MEGAS_MAX ? [megas] : dividirMegas(megas);
    const capacidade = simTelemetryService.preverPlanoTransferencias(
        tenantId,
        deviceId,
        partes,
        LIMITE_DIARIO_PADRAO
    );
    if (!capacidade.disponivel) {
        return {
            disponivel: false,
            codigo: "SIM_MENSAL_NAO_ELEGIVEL",
            motivo: capacidade.motivo
        };
    }

    return {
        disponivel: true,
        codigo: "CAPACIDADE_CONFIRMADA",
        motivo: "Há capacidade actual para todas as partes do pedido. A elegibilidade será novamente verificada após a confirmação manual do pagamento.",
        totalPartes: capacidade.totalPartes
    };
}

function criarTransferencia(tenantId, deviceId, megas, destino, metadata = {}) {
    const erroValidacao = validarPedido(tenantId, deviceId, megas, destino);
    if (erroValidacao) return { error: erroValidacao };

    if (metadata && metadata.externalOrderId !== undefined && !String(metadata.externalOrderId).trim()) {
        return { error: "externalOrderId inválido." };
    }

    const extra = montarMetadata(metadata || {});

    // Idempotência: repetir o mesmo externalOrderId devolve a operação existente.
    if (extra.externalOrderId) {
        const anterior = Object.values(db.operations).find(
            (op) => op.tenantId === tenantId && op.externalOrderId === extra.externalOrderId
        );
        if (anterior) {
            const mesmosDados =
                String(anterior.deviceId) === String(deviceId) &&
                Number(anterior.megas) === Number(megas) &&
                String(anterior.destino) === String(destino) &&
                String(anterior.paymentReference || "") === String(extra.paymentReference || "") &&
                String(anterior.paymentOperator || "") === String(extra.paymentOperator || "") &&
                String(anterior.grupoWhatsApp || "") === String(extra.grupoWhatsApp || "") &&
                String(anterior.clienteWhatsApp || "") === String(extra.clienteWhatsApp || "") &&
                JSON.stringify(anterior.pacotesSnapshot || null) === JSON.stringify(extra.pacotesSnapshot || null) &&
                JSON.stringify(anterior.financiamento || null) === JSON.stringify(extra.financiamento || null);
            if (!mesmosDados) {
                return { error: "externalOrderId já utilizado com dados comerciais diferentes. Verifique a referência de pagamento; nenhuma nova transferência foi criada.", code: "EXTERNAL_ORDER_CONFLICT" };
            }
            return { ...anterior, idempotente: true };
        }
    }

    const opId = genId("OP");
    const reservaFinanceira = financialGate.reservarAntesDaAutorizacao({
        tenantId, operationId: opId, financiamento: extra.financiamento
    });
    if (!reservaFinanceira.ok) return { error: reservaFinanceira.error, code: reservaFinanceira.code };
    const agora = Date.now();
    const permitido = execucaoPermitida();
    const destinoOk = destinoPermitido(destino);
    // Repetir a verificação do Device depois da confirmação do pagamento.
    // Um Device offline não recebe tarefa: a operação permanece PENDENTE até
    // um heartbeat autenticado voltar a confirmar o dispositivo actual.
    const deviceAtual = tenantService.getDeviceDoTenant(tenantId);
    const deviceOnline = !!deviceAtual &&
        deviceAtual.id === deviceId &&
        deviceAtual.autorizado === true &&
        deviceAtual.online === true;
    const simEscolhido = permitido && destinoOk && deviceOnline
        ? simTelemetryService.escolherSimElegivel(tenantId, deviceId, megas, LIMITE_DIARIO_PADRAO)
        : null;

    if (!simEscolhido) {
        db.operations[opId] = {
            id: opId,
            tenantId,
            deviceId,
            tipo: "TRANSFERENCIA_INTERNET",
            megas,
            destino,
            estado: "PENDENTE",
            simId: null,
            simSlot: null,
            subscriptionId: null,
            criadaEmMs: agora,
            iniciadaEmMs: null,
            finalizadaEmMs: null,
            atualizadaEmMs: agora,
            historico: [
                { estado: "CRIADA", emMs: agora },
                { estado: "PENDENTE", emMs: agora }
            ],
            taskId: null,
            motivoPendente: !permitido
                ? "Execução desativada no servidor (AUTOMATION_ALLOW_EXECUTION=false)."
                : (!destinoOk
                    ? MOTIVO_DESTINO_FORA_DA_LISTA
                    : (!deviceOnline
                        ? "Android Agent offline ou não é o Device actualmente associado. A tarefa aguarda novo contacto autenticado."
                        : "Nenhum SIM Vodacom com telemetria válida, subscriptionId conhecido, internet livre e limite diário disponível."))
        };
        Object.assign(db.operations[opId], extra, reservaFinanceira.metadata);
        db.save();
        return db.operations[opId];
    }

    const taskId = genId("TASK");
    const simId = simEscolhido.simId;

    db.operations[opId] = {
        id: opId,
        tenantId,
        deviceId,
        tipo: "TRANSFERENCIA_INTERNET",
        megas,
        destino,
        estado: "AGUARDANDO_EXECUCAO",
        simId,
        simSlot: simEscolhido.slot,
        subscriptionId: simEscolhido.subscriptionId,
        criadaEmMs: agora,
        iniciadaEmMs: null,
        finalizadaEmMs: null,
        atualizadaEmMs: agora,
        historico: [{ estado: "CRIADA", emMs: agora }],
        taskId
    };

    db.pendingTasks[taskId] = {
        id: taskId,
        opId,
        financialOperationId: reservaFinanceira.metadata.financialOperationId || null,
        tenantId,
        deviceId,
        tipo: "TRANSFERENCIA_INTERNET",
        megas,
        destino,
        simId,
        simSlot: simEscolhido.slot,
        subscriptionId: simEscolhido.subscriptionId,
        estado: "AGUARDANDO_EXECUCAO",
        criadaEmMs: agora
    };

    Object.assign(db.operations[opId], extra, reservaFinanceira.metadata);
    db.save();
    return db.operations[opId];
}

/**
 * Um lease expirado NUNCA devolve a tarefa à fila. Uma operação cujo Agent
 * pode ter executado USSD passa para revisão. A evidência tardia do MESMO
 * claim ainda pode ser reconciliada; um segundo claim/USSD não é autorizado.
 */
function reconciliarLeasesExpirados(agora = Date.now()) {
    let alterou = false;

    for (const task of Object.values(db.pendingTasks || {})) {
        const op = db.operations[task.opId];
        if (!op || op.estado !== "EXECUTANDO") continue;
        if (typeof op.leaseExpiresAtMs !== "number" || agora < op.leaseExpiresAtMs) continue;

        op.estado = "PENDENTE_REVISAO";
        op.motivoPendenteRevisao = "LEASE_EXPIRADO_SEM_EVIDENCIA";
        op.atualizadaEmMs = agora;
        task.estado = "PENDENTE_REVISAO";
        task.leaseExpiradoEmMs = agora;
        adicionarHistorico(op, "PENDENTE_REVISAO", agora, "Lease expirado. Tarefa bloqueada para impedir execução duplicada.");
        alterou = true;
    }

    if (alterou) db.save();
    return alterou;
}

function tarefasPendentes(deviceId) {
    if (!execucaoPermitida()) return [];

    reconciliarLeasesExpirados();

    return Object.values(db.pendingTasks)
        .filter((task) => {
            if (String(task.deviceId) !== String(deviceId)) return false;
            if (task.estado && task.estado !== "AGUARDANDO_EXECUCAO") return false;
            const op = db.operations[task.opId];
            if (!op || op.estado !== "AGUARDANDO_EXECUCAO") return false;
            if (!destinoPermitido(op.destino)) return false;

            const sim = simTelemetryService.obterSimOperacional(task.deviceId, task.simSlot);
            if (!sim || sim.tenantId !== task.tenantId) return false;
            if (!simTelemetryService.telemetriaRecente(sim.atualizadoEmMs)) return false;
            if (task.subscriptionId != null && task.subscriptionId !== sim.subscriptionId) return false;
            return true;
        })
        .map((task) => {
            const sim = simTelemetryService.obterSimOperacional(task.deviceId, task.simSlot);
            return {
                ...task,
                simId: task.simId || sim.simId,
                subscriptionId: sim.subscriptionId
            };
        });
}

function validarSimDaTarefa(task, op) {
    const sim = simTelemetryService.obterSimOperacional(task.deviceId, task.simSlot);
    if (!sim) return { error: "SIM Vodacom operacional não encontrado para o slot reservado." };
    if (sim.tenantId !== task.tenantId || sim.deviceId !== task.deviceId) {
        return { error: "SIM não pertence ao Tenant/Device da tarefa." };
    }
    if (sim.simId !== `${task.deviceId}-SLOT${task.simSlot}`) {
        return { error: "Identidade do SIM não corresponde ao identificador reservado." };
    }
    if (task.simId && task.simId !== sim.simId) return { error: "simId da tarefa diverge do SIM registado." };
    if (task.subscriptionId != null && task.subscriptionId !== sim.subscriptionId) {
        return { error: "subscriptionId mudou desde a criação da tarefa. Execução bloqueada." };
    }
    if (!simTelemetryService.telemetriaRecente(sim.atualizadoEmMs)) {
        return { error: "Telemetria do SIM expirou. A tarefa não será executada com leitura antiga." };
    }
    if (op.subscriptionId != null && op.subscriptionId !== sim.subscriptionId) {
        return { error: "subscriptionId da operação diverge do SIM atualmente registado." };
    }
    return { sim };
}

function iniciarTarefa(deviceId, taskId) {
    if (!execucaoPermitida()) {
        return { error: "Execução automatizada está desativada no servidor.", code: "EXECUCAO_DESATIVADA" };
    }

    reconciliarLeasesExpirados();

    const task = db.pendingTasks[taskId];
    if (!task) return { error: "Tarefa não encontrada ou já processada.", code: "TASK_NOT_FOUND" };
    if (String(task.deviceId) !== String(deviceId)) {
        return { error: "Esta tarefa não pertence a este dispositivo.", code: "DEVICE_MISMATCH" };
    }

    const op = db.operations[task.opId];
    if (!op) return { error: "Operação associada não encontrada.", code: "OPERATION_NOT_FOUND" };
    if (op.deviceId !== deviceId || op.tenantId !== task.tenantId) {
        return { error: "Associação Tenant/Device da operação inválida.", code: "OWNERSHIP_MISMATCH" };
    }

    if (!destinoPermitido(op.destino)) {
        return { error: MOTIVO_DESTINO_FORA_DA_LISTA, code: "DESTINO_NAO_PERMITIDO" };
    }

    // Segurança contra duplicação: não devolver um claim ativo para permitir
    // ao Agent voltar a executar o mesmo USSD após timeout/reinício.
    if (op.estado === "EXECUTANDO" || op.estado === "PENDENTE_REVISAO" || task.estado === "EXECUTANDO" || task.estado === "PENDENTE_REVISAO") {
        return { error: "Esta tarefa já foi reclamada ou está em revisão. Não será autorizada uma segunda execução.", code: "TASK_ALREADY_CLAIMED" };
    }

    if (op.estado !== "AGUARDANDO_EXECUCAO" || (task.estado && task.estado !== "AGUARDANDO_EXECUCAO")) {
        return { error: `A operação não pode ser iniciada no estado atual: ${op.estado}.`, code: "INVALID_STATE" };
    }

    const validacaoSim = validarSimDaTarefa(task, op);
    if (validacaoSim.error) return { error: validacaoSim.error, code: "SIM_NOT_READY" };

    const agora = Date.now();
    const claimToken = genId("CLAIM");

    op.estado = "EXECUTANDO";
    op.claimToken = claimToken;
    op.claimDeviceId = deviceId;
    op.leaseExpiresAtMs = agora + LEASE_DURACAO_MS;
    op.iniciadaEmMs = op.iniciadaEmMs || agora;
    op.atualizadaEmMs = agora;
    op.simId = validacaoSim.sim.simId;
    op.simSlot = validacaoSim.sim.slot;
    op.subscriptionId = validacaoSim.sim.subscriptionId;
    task.estado = "EXECUTANDO";
    task.claimedEmMs = agora;
    adicionarHistorico(op, "EXECUTANDO", agora);
    db.save();

    return {
        ok: true,
        claimToken,
        leaseExpiresAtMs: op.leaseExpiresAtMs,
        simId: validacaoSim.sim.simId,
        simSlot: validacaoSim.sim.slot,
        subscriptionId: validacaoSim.sim.subscriptionId,
        estado: op.estado,
        idempotente: false
    };
}

function registrarResultadoInterno(taskId, dados) {
    const {
        deviceId,
        claimToken,
        simId,
        simSlot,
        subscriptionId,
        saldoAntesMB,
        saldoDepoisMB,
        sucessoRedeReportado,
        logBruto
    } = dados || {};

    reconciliarLeasesExpirados();

    const task = db.pendingTasks[taskId];
    if (!task) return { error: "Tarefa não encontrada ou resultado já registado.", code: "TASK_NOT_FOUND" };

    if (typeof claimToken !== "string" || !claimToken.trim()) {
        return { error: "claimToken obrigatório.", code: "CLAIM_REQUIRED" };
    }
    if (claimToken !== db.operations[task.opId]?.claimToken) {
        return { error: "claimToken não corresponde à execução autorizada.", code: "CLAIM_MISMATCH" };
    }
    if (!deviceId || String(task.deviceId) !== String(deviceId)) {
        return { error: "O Device autenticado não é o proprietário desta tarefa.", code: "DEVICE_MISMATCH" };
    }

    const op = db.operations[task.opId];
    if (!op) return { error: "Operação associada não encontrada.", code: "OPERATION_NOT_FOUND" };
    if (op.claimDeviceId !== deviceId || op.deviceId !== deviceId) {
        return { error: "Claim não pertence ao Device autenticado.", code: "CLAIM_DEVICE_MISMATCH" };
    }

    const slotEsperado = task.simSlot;
    const simIdEsperado = task.simId || `${task.deviceId}-SLOT${slotEsperado}`;
    const subscriptionEsperado = task.subscriptionId ?? op.subscriptionId;

    if (simId !== simIdEsperado) return { error: "simId reportado não corresponde ao SIM escolhido pelo Backend.", code: "SIM_ID_MISMATCH" };
    if (!Number.isInteger(simSlot) || simSlot !== slotEsperado) return { error: "simSlot reportado não corresponde ao SIM escolhido pelo Backend.", code: "SIM_SLOT_MISMATCH" };
    if (!Number.isInteger(subscriptionId) || subscriptionId !== subscriptionEsperado) {
        return { error: "subscriptionId reportado não corresponde à subscrição autorizada pelo Backend.", code: "SUBSCRIPTION_MISMATCH" };
    }

    const leaseExpiradoEmRevisao =
        op.estado === "PENDENTE_REVISAO" &&
        op.motivoPendenteRevisao === "LEASE_EXPIRADO_SEM_EVIDENCIA";
    if (op.estado !== "EXECUTANDO" && !leaseExpiradoEmRevisao) {
        return { error: `Resultado rejeitado. Estado atual: ${op.estado}.`, code: "INVALID_RESULT_STATE" };
    }

    const saldoAntesValido = Number.isInteger(saldoAntesMB) && saldoAntesMB >= 0;
    const saldoDepoisValido = Number.isInteger(saldoDepoisMB) && saldoDepoisMB >= 0;
    let estadoFinal = "PENDENTE_REVISAO";
    let diferenca = null;

    let motivoRevisao = null;

    if (saldoAntesValido && saldoDepoisValido) {
        diferenca = saldoAntesMB - saldoDepoisMB;

        // A diferença de saldo sozinha não conclui. A rede também tem de
        // ter confirmado o sucesso de forma explícita (true). Ausente ou
        // nulo significa "resultado desconhecido" e vai para revisão.
        if (diferenca === op.megas && sucessoRedeReportado === true) {
            estadoFinal = "CONCLUIDA";
        } else if (diferenca === 0 && sucessoRedeReportado === false) {
            estadoFinal = "FALHOU";
        } else if (diferenca === op.megas) {
            motivoRevisao = "Saldo compatível, mas a rede não confirmou o sucesso (sucessoRedeReportado ausente ou nulo).";
        } else {
            motivoRevisao = `Diferença observada (${diferenca} MB) diferente da quantidade pedida (${op.megas} MB).`;
        }
    } else {
        motivoRevisao = "Leitura de saldo antes e/ou depois ausente ou inválida.";
    }

    const agora = Date.now();
    op.estado = estadoFinal;
    op.saldoAntesMB = saldoAntesValido ? saldoAntesMB : null;
    op.saldoDepoisMB = saldoDepoisValido ? saldoDepoisMB : null;
    op.diferencaObservadaMB = diferenca;
    op.sucessoRedeReportado = typeof sucessoRedeReportado === "boolean" ? sucessoRedeReportado : null;
    const logTexto = typeof logBruto === "string" ? logBruto : null;
    op.logBruto = logTexto ? logTexto.slice(0, 12000) : null;
    op.motivoRevisao = estadoFinal === "PENDENTE_REVISAO" ? motivoRevisao : null;
    op.evidencias = {
        logBrutoTamanho: logTexto ? logTexto.length : 0,
        logBrutoTruncado: logTexto ? logTexto.length > 12000 : false,
        logBrutoSha256: logTexto ? crypto.createHash("sha256").update(logTexto).digest("hex") : null,
        diferencaObservadaMB: diferenca,
        quantidadePedidaMB: op.megas,
        deviceId,
        simId,
        simSlot,
        subscriptionId,
        recebidaEmMs: agora,
        saldoAntesMB: saldoAntesValido ? saldoAntesMB : null,
        saldoDepoisMB: saldoDepoisValido ? saldoDepoisMB : null,
        sucessoRedeReportado: typeof sucessoRedeReportado === "boolean" ? sucessoRedeReportado : null
    };
    op.finalizadaEmMs = agora;
    op.atualizadaEmMs = agora;
    op.leaseExpiresAtMs = null;
    adicionarHistorico(op, estadoFinal, agora, leaseExpiradoEmRevisao ? "Evidência tardia reconciliada pelo mesmo claim." : null);

    if (saldoDepoisValido) {
        // A consulta USSD do Agent devolve a quota mensal transferível,
        // não o saldo geral. Actualizar o campo que governa a próxima selecção
        // de SIM e manter as duas métricas separadas.
        simTelemetryService.registrarLeituraQuotaTransferivel(
            deviceId,
            simSlot,
            subscriptionId,
            saldoDepoisMB,
            agora,
            false
        );
    }

    if (estadoFinal === "CONCLUIDA") {
        simTelemetryService.registrarTransferenciaConcluida(deviceId, simSlot, subscriptionId, op.id, false);
    }

    delete db.pendingTasks[taskId];
    db.save();

    return { ok: true, estado: estadoFinal, operacao: op };
}


// ============================================================
// FASE 2: PENDENTES, PEDIDOS GRANDES E REVISÃO MANUAL
// ============================================================

function execucaoPermitida() {
    return String(process.env.AUTOMATION_ALLOW_EXECUTION || "false").toLowerCase() === "true";
}

/**
 * Travão obrigatório: só destinos explicitamente listados podem receber tarefas.
 * Lista ausente, vazia ou inválida bloqueia tudo (fail-closed). A comparação usa
 * os últimos 9 dígitos, por isso 857286555 e 258857286555 são equivalentes.
 */
function normalizarDestino(valor) {
    return String(valor || "").replace(/\D/g, "").slice(-9);
}

function destinosPermitidos() {
    return String(process.env.AUTOMATION_ALLOWED_DESTINATIONS || "")
        .split(",")
        .map(normalizarDestino)
        .filter((numero) => numero.length === 9);
}

function destinoPermitido(destino) {
    const bruto = String(process.env.AUTOMATION_ALLOWED_DESTINATIONS || "").trim();
    if (!bruto) return false;
    return destinosPermitidos().includes(normalizarDestino(destino));
}

const MOTIVO_DESTINO_FORA_DA_LISTA =
    "Destino fora da lista de destinos permitidos: configure AUTOMATION_ALLOWED_DESTINATIONS com números de teste autorizados. Nada foi enviado.";

function copiarPacotesSnapshot(pacotes) {
    if (!Array.isArray(pacotes) || pacotes.length === 0 || pacotes.length > 20) return null;
    return pacotes.map(item => ({
        productId: item?.productId ? String(item.productId).slice(0, 100) : null,
        nome: item?.nome ? String(item.nome).slice(0, 100) : "Pacote sem nome",
        quantidadeMB: Number.isSafeInteger(Number(item?.quantidadeMB)) ? Number(item.quantidadeMB) : null,
        categoria: String(item?.categoria || "NAO_DEFINIDA").trim().toUpperCase().slice(0, 24),
        validadeDias: item?.validadeDias == null || item.validadeDias === ""
            ? null
            : (Number.isSafeInteger(Number(item.validadeDias)) ? Number(item.validadeDias) : null),
        quantity: Number.isSafeInteger(Number(item?.quantity)) ? Number(item.quantity) : null,
        precoUnitarioMT: item?.precoUnitarioMT == null || item.precoUnitarioMT === ""
            ? null
            : (Number.isFinite(Number(item.precoUnitarioMT)) ? Number(item.precoUnitarioMT) : null),
        totalMT: item?.totalMT == null || item.totalMT === ""
            ? null
            : (Number.isFinite(Number(item.totalMT)) ? Number(item.totalMT) : null)
    }));
}

function montarMetadata(metadata = {}) {
    const corta = (v, n) => (v ? String(v).slice(0, n) : null);
    return {
        externalOrderId: metadata.externalOrderId ? String(metadata.externalOrderId).trim().slice(0, 128) : null,
        paymentReference: corta(metadata.paymentReference, 160),
        paymentOperator: corta(metadata.paymentOperator, 40),
        origem: metadata.origem ? corta(metadata.origem, 64) : "TENANT_APP",
        grupoWhatsApp: corta(metadata.grupoWhatsApp, 128),
        clienteWhatsApp: corta(metadata.clienteWhatsApp, 128),
        autorizadoPor: corta(metadata.autorizadoPor, 128),
        pacotesSnapshot: copiarPacotesSnapshot(metadata.pacotesSnapshot),
        financiamento: metadata.financiamento == null ? null : {
            tipo: String(metadata.financiamento.tipo || "").trim().toUpperCase(),
            customerId: metadata.financiamento.customerId == null ? null : String(metadata.financiamento.customerId).trim().slice(0, 160),
            valorCentavos: metadata.financiamento.valorCentavos
        }
    };
}

const ESTADOS_ATIVOS = ["AGUARDANDO_EXECUCAO", "EXECUTANDO", "PENDENTE_REVISAO"];

function obterOperacao(opId) {
    return Object.prototype.hasOwnProperty.call(db.operations, opId) ? db.operations[opId] : null;
}

function alocarTarefa(op, sim, agora) {
    const taskId = genId("TASK");

    op.estado = "AGUARDANDO_EXECUCAO";
    op.simId = sim.simId;
    op.simSlot = sim.slot;
    op.subscriptionId = sim.subscriptionId;
    op.taskId = taskId;
    op.atualizadaEmMs = agora;
    delete op.motivoPendente;
    adicionarHistorico(op, "AGUARDANDO_EXECUCAO", agora, "SIM escolhido pelo Backend.");

    db.pendingTasks[taskId] = {
        id: taskId,
        opId: op.id,
        financialOperationId: op.financialOperationId || null,
        tenantId: op.tenantId,
        deviceId: op.deviceId,
        tipo: op.tipo,
        megas: op.megas,
        destino: op.destino,
        simId: sim.simId,
        simSlot: sim.slot,
        subscriptionId: sim.subscriptionId,
        estado: "AGUARDANDO_EXECUCAO",
        criadaEmMs: agora
    };
}

/** Uma suboperação só avança quando todas as anteriores estão CONCLUIDA e nenhuma está ativa. */
function podeAvancarSubop(op) {
    const pedido = db.pedidos[op.pedidoId];
    if (!pedido) return true;

    for (const id of pedido.subOps) {
        const outra = db.operations[id];
        if (!outra || outra.id === op.id) continue;
        if (outra.seq < op.seq && outra.estado !== "CONCLUIDA") return false;
        if (ESTADOS_ATIVOS.includes(outra.estado)) return false;
    }

    return true;
}

/**
 * Quando uma parte de um pedido grande falha, as partes seguintes que ainda não
 * foram alocadas ficariam à espera para sempre (podeAvancarSubop exige todas as
 * anteriores CONCLUIDA): o cliente receberia só parte do volume e o resto ficaria
 * em PENDENTE sem desfecho. Esta função cancela-as com motivo explícito.
 * Partes já alocadas, em execução ou em revisão não são tocadas.
 */
function cancelarSubopsOrfas(tenantId = null) {
    const agora = Date.now();
    let alterou = false;

    for (const pedido of Object.values(db.pedidos || {})) {
        if (tenantId && pedido.tenantId !== tenantId) continue;

        const partes = (pedido.subOps || []).map((id) => db.operations[id]).filter(Boolean);
        const menorSeqFalhada = partes
            .filter((parte) => parte.estado === "FALHOU")
            .reduce((menor, parte) => Math.min(menor, parte.seq || 0), Infinity);
        if (menorSeqFalhada === Infinity) continue;

        for (const op of partes) {
            if (op.estado !== "PENDENTE" || op.taskId) continue;
            if ((op.seq || 0) <= menorSeqFalhada) continue;

            const motivo = `Não executada: a parte ${menorSeqFalhada} falhou e esta parte dependia dela. Não existe prova de falha de rede para esta suboperação.`;
            op.estado = "PENDENTE_REVISAO";
            op.motivoPendente = null;
            op.motivoFalha = null;
            op.motivoPendenteRevisao = "SUBOP_CANCELADA_SEM_EXECUCAO";
            op.finalizadaEmMs = agora;
            op.atualizadaEmMs = agora;
            adicionarHistorico(op, "PENDENTE_REVISAO", agora, motivo);

            db.auditar({
                tenantId: op.tenantId,
                acao: "SUBOPERACAO_CANCELADA",
                operacaoId: op.id,
                pedidoId: pedido.id,
                motivo
            });
            alterou = true;
        }
    }

    if (alterou) db.save();
    return alterou;
}

/**
 * Fixa SIM/subscrição para cada parte de um pedido grande antes de criar a
 * primeira tarefa. Uma parte planeada nunca muda para outro SIM automaticamente.
 * Se a telemetria ou a capacidade não cobrir o plano completo, nenhuma parte
 * desse pedido é alocada; o Backend volta a avaliar quando receber telemetria.
 */
function fixarPlanoSimSuboperacoes(tenantId = null, agora = Date.now()) {
    let alterou = false;
    const pedidos = Object.values(db.pedidos || {})
        .filter(pedido => pedido && pedido.id && pedido.tenantId &&
            (!tenantId || pedido.tenantId === tenantId))
        .sort((a, b) => (a.criadoEmMs || 0) - (b.criadoEmMs || 0));

    for (const pedido of pedidos) {
        const subOps = (pedido.subOps || [])
            .map(id => db.operations[id])
            .filter(Boolean);
        const pendentesSemSim = subOps.filter(op =>
            op.estado === "PENDENTE" &&
            !op.taskId &&
            op.simId == null &&
            op.simSlot == null &&
            op.subscriptionId == null
        );
        if (!pendentesSemSim.length) continue;

        const deviceAtual = tenantService.getDeviceDoTenant(pedido.tenantId);
        if (!deviceAtual || deviceAtual.id !== pedido.deviceId ||
            deviceAtual.autorizado !== true || deviceAtual.online !== true ||
            !destinoPermitido(pedido.destino)) {
            continue;
        }

        const primeira = pendentesSemSim[0];
        const erro = validarPedido(
            pedido.tenantId,
            pedido.deviceId,
            primeira.megas,
            pedido.destino
        );
        if (erro) continue;

        const capacidade = simTelemetryService.preverPlanoTransferencias(
            pedido.tenantId,
            pedido.deviceId,
            pendentesSemSim.map(op => op.megas),
            LIMITE_DIARIO_PADRAO
        );

        if (!capacidade.disponivel ||
            !Array.isArray(capacidade.plano) ||
            capacidade.plano.length !== pendentesSemSim.length) {
            const motivo = `Plano de SIM indisponível: ${capacidade.motivo || "capacidade não confirmada"}. Nenhuma parte será atribuída a outro SIM.`;
            for (const op of pendentesSemSim) {
                if (op.motivoPendente !== motivo) {
                    op.motivoPendente = motivo;
                    alterou = true;
                }
            }
            continue;
        }

        const atribuicoes = [];
        let planoValido = true;
        for (let indice = 0; indice < pendentesSemSim.length; indice += 1) {
            const item = capacidade.plano[indice];
            const simEscolhido = item && Number.isInteger(item.slot)
                ? simTelemetryService.obterSimOperacional(pedido.deviceId, item.slot)
                : null;
            if (!simEscolhido ||
                simEscolhido.tenantId !== pedido.tenantId ||
                simEscolhido.deviceId !== pedido.deviceId ||
                simEscolhido.slot !== item.slot ||
                simEscolhido.simId !== `${pedido.deviceId}-SLOT${item.slot}` ||
                !Number.isInteger(simEscolhido.subscriptionId)) {
                planoValido = false;
                break;
            }
            atribuicoes.push({ op: pendentesSemSim[indice], sim: simEscolhido });
        }

        if (!planoValido || atribuicoes.length !== pendentesSemSim.length) {
            const motivo = "O plano de SIM devolveu uma identidade de SIM incompleta. Aguardando revisão, sem fallback.";
            for (const op of pendentesSemSim) {
                if (op.motivoPendente !== motivo) {
                    op.motivoPendente = motivo;
                    alterou = true;
                }
            }
            continue;
        }

        for (const { op, sim: simEscolhido } of atribuicoes) {
            op.simId = simEscolhido.simId;
            op.simSlot = simEscolhido.slot;
            op.subscriptionId = simEscolhido.subscriptionId;
            op.simPlaneadoEmMs = agora;
            op.motivoPendente = `SIM ${simEscolhido.slot + 1} fixado para esta parte; não haverá troca automática.`;
            db.auditar?.({
                tenantId: pedido.tenantId,
                acao: "SIM_PLANO_FIXADO",
                pedidoId: pedido.id,
                operacaoId: op.id,
                simId: simEscolhido.simId,
                simSlot: simEscolhido.slot,
                subscriptionId: simEscolhido.subscriptionId
            });
            alterou = true;
        }
    }

    if (alterou) db.save();
    return alterou;
}

/**
 * Tenta dar SIM e tarefa às operações PENDENTE (as mais antigas primeiro).
 * Corre quando chega telemetria, quando uma operação termina, quando uma
 * revisão é resolvida e a cada minuto. Devolve quantas foram alocadas.
 */
function reprocessarPendentes(tenantId = null) {
    // Corre mesmo com a execução desativada: cancelar partes órfãs não executa USSD.
    cancelarSubopsOrfas(tenantId);

    if (!execucaoPermitida()) return 0;

    reconciliarLeasesExpirados();

    const agora = Date.now();
    fixarPlanoSimSuboperacoes(tenantId, agora);

    const pendentes = Object.values(db.operations)
        .filter((op) =>
            op.estado === "PENDENTE" &&
            !op.taskId &&
            (!tenantId || op.tenantId === tenantId)
        )
        .sort((a, b) => (a.criadaEmMs - b.criadaEmMs) || ((a.seq || 0) - (b.seq || 0)));

    let alocadas = 0;
    let alterou = false;

    for (const op of pendentes) {
        if (op.pedidoId && !podeAvancarSubop(op)) continue;

        if (!destinoPermitido(op.destino)) {
            if (op.motivoPendente !== MOTIVO_DESTINO_FORA_DA_LISTA) {
                op.motivoPendente = MOTIVO_DESTINO_FORA_DA_LISTA;
                alterou = true;
            }
            continue;
        }

        // Não alocar uma tarefa enquanto o Agent não provar que voltou a
        // estar online através de uma chamada autenticada recente.
        const deviceAtual = tenantService.getDeviceDoTenant(op.tenantId);
        if (!deviceAtual ||
            deviceAtual.id !== op.deviceId ||
            deviceAtual.autorizado !== true ||
            deviceAtual.online !== true) {
            const motivo = "Android Agent offline ou não é o Device actualmente associado. A aguardar novo contacto autenticado.";
            if (op.motivoPendente !== motivo) {
                op.motivoPendente = motivo;
                alterou = true;
            }
            continue;
        }

        const erro = validarPedido(op.tenantId, op.deviceId, op.megas, op.destino);

        if (erro) {
            if (op.motivoPendente !== erro) {
                op.motivoPendente = erro;
                alterou = true;
            }
            continue;
        }

        const temVinculoSim = op.simId != null || op.simSlot != null || op.subscriptionId != null;
        if (op.pedidoId && !temVinculoSim) {
            const motivo = op.motivoPendente ||
                "Aguarda plano de SIM completo. Não será seleccionado outro SIM automaticamente.";
            if (op.motivoPendente !== motivo) {
                op.motivoPendente = motivo;
                alterou = true;
            }
            continue;
        }
        if (temVinculoSim &&
            (!op.simId || !Number.isInteger(op.simSlot) ||
                !Number.isInteger(op.subscriptionId) ||
                op.simId !== `${op.deviceId}-SLOT${op.simSlot}`)) {
            op.estado = "PENDENTE_REVISAO";
            op.motivoPendenteRevisao = "SIM_PLAN_INCOMPLETE";
            op.atualizadaEmMs = agora;
            adicionarHistorico(op, "PENDENTE_REVISAO", agora, "A identidade do SIM planeado está incompleta; não será escolhido um SIM alternativo.");
            db.auditar?.({
                tenantId: op.tenantId,
                acao: "SIM_PLANO_INVALIDO",
                operacaoId: op.id,
                pedidoId: op.pedidoId || null
            });
            alterou = true;
            continue;
        }

        const simEscolhido = simTelemetryService.escolherSimElegivel(
            op.tenantId,
            op.deviceId,
            op.megas,
            LIMITE_DIARIO_PADRAO,
            op.simId || null,
            op.simId ? op.subscriptionId : null,
            op.id
        );

        if (!simEscolhido || (op.simId && simEscolhido.slot !== op.simSlot)) {
            if (op.simId) {
                const motivo = `SIM ${op.simSlot + 1} planeado indisponível ou com telemetria/quota insuficiente. A operação permanece pendente; não haverá troca automática de SIM.`;
                if (op.motivoPendente !== motivo) {
                    op.motivoPendente = motivo;
                    alterou = true;
                }
            }
            continue;
        }

        alocarTarefa(op, simEscolhido, agora);
        alocadas++;
        alterou = true;
    }

    if (alterou) db.save();

    return alocadas;
}

function registrarResultado(taskId, dados) {
    const tarefa = Object.prototype.hasOwnProperty.call(db.pendingTasks, taskId)
        ? db.pendingTasks[taskId]
        : null;
    const tenantId = tarefa ? tarefa.tenantId : null;

    const resultado = registrarResultadoInterno(taskId, dados);

    if (resultado && resultado.error) {
        db.auditar({
            tenantId,
            acao: "RESULTADO_REJEITADO",
            taskId: String(taskId).slice(0, 64),
            operacaoId: tarefa ? tarefa.opId : null,
            deviceId: dados && dados.deviceId ? String(dados.deviceId).slice(0, 64) : null,
            code: resultado.code || null
        });
        db.save();
    }

    if (tenantId && resultado && !resultado.error) {
        try {
            reprocessarPendentes(tenantId);
        } catch (err) {
            console.error("Erro ao reprocessar pendentes:", err?.message || err);
        }
        try {
            reconciliarLiquidacoesFinanceiras();
        } catch (err) {
            console.error("Erro ao reconciliar liquidações financeiras:", err?.message || err);
        }
    }

    return resultado;
}

// ---------------- pedidos grandes (suboperações) ----------------

function dividirMegas(total) {
    const partes = Math.ceil(total / MEGAS_MAX);
    const base = Math.floor(total / partes);
    const resto = total % partes;
    return Array.from({ length: partes }, (_, i) => base + (i < resto ? 1 : 0));
}

function resumoPedido(pedido) {
    const subs = pedido.subOps.map((id) => db.operations[id]).filter(Boolean);
    const soma = (lista) => lista.reduce((t, o) => t + o.megas, 0);

    const porEstado = (...estados) => subs.filter((o) => estados.includes(o.estado));

    const confirmado = soma(porEstado("CONCLUIDA"));
    const emExecucao = soma(porEstado("AGUARDANDO_EXECUCAO", "EXECUTANDO"));
    const emRevisao = soma(porEstado("PENDENTE_REVISAO"));
    const falhado = soma(porEstado("FALHOU"));
    const naoProcessado = soma(porEstado("PENDENTE"));

    let estado = "PENDENTE";
    if (subs.length && subs.every((o) => o.estado === "CONCLUIDA")) estado = "CONCLUIDA";
    else if (emRevisao > 0) estado = "PENDENTE_REVISAO";
    else if (falhado > 0) estado = "FALHOU";

    return {
        id: pedido.id,
        tenantId: pedido.tenantId,
        destino: pedido.destino,
        estado,
        megasSolicitados: pedido.megasSolicitados,
        megasDivididos: soma(subs),
        megasConfirmados: confirmado,
        megasEmExecucao: emExecucao,
        megasEmRevisao: emRevisao,
        megasFalhados: falhado,
        megasNaoProcessados: naoProcessado,
        megasPendentes: pedido.megasSolicitados - confirmado,
        criadoEmMs: pedido.criadoEmMs,
        externalOrderId: pedido.externalOrderId || null,
        paymentReference: pedido.paymentReference || null,
        paymentOperator: pedido.paymentOperator || null,
        origem: pedido.origem || null,
        pacotesSnapshot: pedido.pacotesSnapshot || null,
        suboperacoes: subs.map((o) => ({
            id: o.id,
            seq: o.seq,
            megas: o.megas,
            estado: o.estado,
            simSlot: o.simSlot
        }))
    };
}

/**
 * Cria um pedido. Até 10.240 MB é uma operação normal. Acima disso o Backend
 * divide em suboperações (cada uma com o seu SIM, tarefa e validação), que
 * avançam uma de cada vez.
 */
function criarPedido(tenantId, deviceId, megas, destino, metadata = {}) {
    const erro = validarPedido(tenantId, deviceId, megas, destino, { maxMegas: PEDIDO_MAX_MB });
    if (erro) return { error: erro };

    if (metadata && metadata.externalOrderId !== undefined && !String(metadata.externalOrderId).trim()) {
        return { error: "externalOrderId inválido." };
    }
    const extra = montarMetadata(metadata || {});

    // Idempotência também para pedidos grandes divididos em suboperações.
    if (extra.externalOrderId) {
        const anterior = Object.values(db.pedidos).find(pedido =>
            pedido.tenantId === tenantId && pedido.externalOrderId === extra.externalOrderId
        );
        if (anterior) {
            const mesmosDados =
                String(anterior.deviceId) === String(deviceId) &&
                Number(anterior.megasSolicitados) === Number(megas) &&
                String(anterior.destino) === String(destino) &&
                String(anterior.paymentReference || "") === String(extra.paymentReference || "") &&
                String(anterior.paymentOperator || "") === String(extra.paymentOperator || "") &&
                JSON.stringify(anterior.pacotesSnapshot || null) === JSON.stringify(extra.pacotesSnapshot || null) &&
                JSON.stringify(anterior.financiamento || null) === JSON.stringify(extra.financiamento || null);
            if (!mesmosDados) {
                return { error: "externalOrderId já utilizado com dados diferentes. Nenhuma nova transferência foi criada.", code: "EXTERNAL_ORDER_CONFLICT" };
            }
            return {
                idempotente: true,
                pedido: resumoPedido(anterior),
                operacao: db.operations[anterior.subOps?.[0]] || null
            };
        }
    }

    if (megas <= MEGAS_MAX) {
        const operacao = criarTransferencia(tenantId, deviceId, megas, destino, extra);
        return operacao.error ? operacao : { operacao, idempotente: operacao.idempotente === true };
    }

    const agora = Date.now();
    const pedidoId = genId("PED");
    const reservaFinanceira = financialGate.reservarAntesDaAutorizacao({
        tenantId, operationId: pedidoId, financiamento: extra.financiamento
    });
    if (!reservaFinanceira.ok) return { error: reservaFinanceira.error, code: reservaFinanceira.code };
    const partes = dividirMegas(megas);
    const subOps = [];

    partes.forEach((mb, i) => {
        const opId = genId("OP");

        db.operations[opId] = {
            id: opId,
            tenantId,
            deviceId,
            tipo: "TRANSFERENCIA_INTERNET",
            megas: mb,
            destino,
            estado: "PENDENTE",
            simId: null,
            simSlot: null,
            subscriptionId: null,
            pedidoId,
            seq: i + 1,
            totalPartes: partes.length,
            criadaEmMs: agora,
            iniciadaEmMs: null,
            finalizadaEmMs: null,
            atualizadaEmMs: agora,
            historico: [
                { estado: "CRIADA", emMs: agora },
                { estado: "PENDENTE", emMs: agora }
            ],
            taskId: null,
            motivoPendente: i === 0
                ? "Aguardando SIM Vodacom elegível."
                : "Aguardando a conclusão validada da suboperação anterior."
        };
        Object.assign(db.operations[opId], extra, reservaFinanceira.metadata);

        subOps.push(opId);
    });

    db.pedidos[pedidoId] = {
        id: pedidoId,
        tenantId,
        deviceId,
        destino,
        megasSolicitados: megas,
        subOps,
        criadoEmMs: agora,
        ...extra,
        ...reservaFinanceira.metadata
    };

    db.save();

    reprocessarPendentes(tenantId);

    return {
        pedido: resumoPedido(db.pedidos[pedidoId]),
        operacao: db.operations[subOps[0]]
    };
}

function listarPedidos(tenantId) {
    return Object.values(db.pedidos)
        .filter((p) => p.tenantId === tenantId)
        .sort((a, b) => b.criadoEmMs - a.criadoEmMs)
        .map(resumoPedido);
}

// ---------------- revisão manual ----------------

/**
 * Resolve uma operação em PENDENTE_REVISAO com uma decisão humana auditada.
 * CONFIRMAR: conta como concluída (e consome 1 transferência diária do SIM).
 * FALHOU: marca como falhada e liberta a capacidade reservada.
 * A tarefa e o claim são invalidados: evidência que chegue depois é recusada.
 */
function resolverRevisao(tenantId, opId, dados = {}, autor = "tenant") {
    const op = obterOperacao(opId);

    if (!op || op.tenantId !== tenantId) {
        return { error: "Operação não encontrada.", code: "OPERACAO_NAO_ENCONTRADA" };
    }

    if (op.estado !== "PENDENTE_REVISAO") {
        return { error: "A operação não está pendente de revisão.", code: "NAO_ESTA_EM_REVISAO" };
    }

    const decisao = String(dados.decisao || "").toUpperCase();

    if (decisao !== "CONFIRMAR" && decisao !== "FALHOU") {
        return { error: "Decisão inválida. Use CONFIRMAR ou FALHOU.", code: "DECISAO_INVALIDA" };
    }

    if (decisao === "CONFIRMAR" && autor !== "admin") {
        return {
            error: "Só o administrador pode confirmar uma operação em revisão.",
            code: "CONFIRMAR_SO_ADMIN"
        };
    }

    const motivo = String(dados.motivo || "").trim();

    if (motivo.length < 5) {
        return { error: "Indique o motivo da decisão (mínimo 5 caracteres).", code: "MOTIVO_OBRIGATORIO" };
    }

    const agora = Date.now();

    if (decisao === "CONFIRMAR") {
        const contador = simTelemetryService.registrarTransferenciaConcluida(
            op.deviceId, op.simSlot, op.subscriptionId, op.id, false
        );
        if (!contador || contador.ok !== true) {
            return {
                error: "Não foi possível validar a SIM/subscrição desta operação. A revisão continua pendente.",
                code: "SIM_COUNTER_FAILED"
            };
        }
        op.estado = "CONCLUIDA";
    } else {
        op.estado = "FALHOU";
    }

    op.finalizadaEmMs = agora;
    op.atualizadaEmMs = agora;
    op.claimToken = null;
    op.leaseExpiresAtMs = null;
    op.resolucaoManual = { decisao, motivo: motivo.slice(0, 300), por: autor, emMs: agora };
    adicionarHistorico(op, op.estado, agora, `Revisão manual (${autor}): ${decisao}. ${motivo.slice(0, 200)}`);

    if (op.taskId && Object.prototype.hasOwnProperty.call(db.pendingTasks, op.taskId)) {
        delete db.pendingTasks[op.taskId];
    }

    db.auditar({
        tenantId,
        acao: "REVISAO_RESOLVIDA",
        operacaoId: op.id,
        decisao,
        motivo: motivo.slice(0, 300),
        por: autor
    });

    db.save();

    reprocessarPendentes(tenantId);
    reconciliarLiquidacoesFinanceiras();

    return { ok: true, operacao: op };
}

function listarOperacoes(tenantId) {
    reconciliarLeasesExpirados();
    return Object.values(db.operations)
        .filter((operation) => operation.tenantId === tenantId)
        .sort((a, b) => (b.atualizadaEmMs || b.criadaEmMs || 0) - (a.atualizadaEmMs || a.criadaEmMs || 0));
}

function reconciliarLiquidacoesFinanceiras() {
    const resumo = operationSettlementService.liquidarOperacoes(db.operations, { pedidos: db.pedidos });
    const fila = db.system.financialReviewQueue ||= {};
    const chavesActivas = new Set();
    let alterou = false;
    function guardar(issue) {
        const finId = issue.financialOperationId || issue.operationId || "SEM_ID";
        const key = `${issue.tenantId}|${finId}`;
        chavesActivas.add(key);
        const anterior = fila[key];
        if (anterior?.estado === "PENDENTE_REVISAO" && anterior.codigo === issue.codigo) return;
        fila[key] = {
            tenantId: issue.tenantId, operationId: issue.operationId || null, financialOperationId: finId,
            codigo: issue.codigo || "REVISAO_FINANCEIRA",
            detalhe: String(issue.detalhe || "Revisão financeira obrigatória.").slice(0, 500),
            estado: "PENDENTE_REVISAO", criadaEmMs: anterior?.criadaEmMs || Date.now(), atualizadaEmMs: Date.now()
        };
        db.auditar?.({ tenantId: issue.tenantId, acao: "FINANCIAL_SETTLEMENT_REVIEW_REQUIRED",
            operationId: issue.operationId || null, financialOperationId: finId, codigo: issue.codigo || "REVISAO_FINANCEIRA" });
        alterou = true;
    }
    for (const issue of resumo.inconsistencias) guardar(issue);
    for (const issue of resumo.erros) guardar({ ...issue, codigo:"ERRO_LIQUIDACAO", detalhe:issue.detalhe || "A liquidação financeira falhou." });

    for (const pedido of Object.values(db.pedidos || {})) {
        if (pedido?.financialRequired !== true) continue;
        const ids = Array.isArray(pedido.subOps) ? pedido.subOps : [];
        const ausentes = ids.filter(id => !db.operations?.[id]);
        if (!ids.length || ausentes.length) guardar({
            tenantId:pedido.tenantId,operationId:ausentes[0]||null,financialOperationId:pedido.id,
            codigo:"SUBOPERACAO_AUSENTE",
            detalhe:!ids.length?"O pedido financiado não contém suboperações.":`Suboperações ausentes: ${ausentes.join(", ")}.`
        });
    }
    const ledger=operationSettlementService.obterLedger();
    for (const reserva of ledger.listarReservas().filter(r=>r.estado==="ATIVA")) {
        const ligada=Object.values(db.operations||{}).some(op=>op&&op.tenantId===reserva.tenantId&&
            (op.financialOperationId||op.pedidoId||op.id)===reserva.operationId)||
            db.pedidos?.[reserva.operationId]?.tenantId===reserva.tenantId;
        if(!ligada)guardar({tenantId:reserva.tenantId,operationId:null,financialOperationId:reserva.operationId,
            codigo:"RESERVA_SEM_OPERACAO",detalhe:"Existe reserva activa sem operação/pedido persistido. Mantida para revisão humana."});
    }
    for (const [key, item] of Object.entries(fila)) {
        if (!item || item.estado !== "PENDENTE_REVISAO" || chavesActivas.has(key)) continue;

        // Uma revisão não pode ser encerrada se a operação ou o pedido
        // que originou a revisão desapareceu do armazenamento persistido.
        const operacaoFonte = Object.values(db.operations || {}).find(op =>
            op && op.tenantId === item.tenantId &&
            (op.financialOperationId || op.pedidoId || op.id) === item.financialOperationId
        );
        const pedidoFonte = Object.values(db.pedidos || {}).find(pedido =>
            pedido && pedido.tenantId === item.tenantId &&
            (pedido.financialOperationId || pedido.id || pedido.externalOrderId) === item.financialOperationId
        );
        const reservaFonte = ledger.obterReserva({
            tenantId: item.tenantId,
            operationId: item.financialOperationId
        });
        const existeFonte = Boolean(operacaoFonte || pedidoFonte);
        const fonteFinanceiraIdentificada = operacaoFonte?.financialRequired === true ||
            pedidoFonte?.financialRequired === true || Boolean(reservaFonte);
        if (!existeFonte || !fonteFinanceiraIdentificada) {
            const codigoSemFonte = existeFonte
                ? "METADADOS_FINANCEIROS_AUSENTES"
                : "REGISTO_FINANCEIRO_AUSENTE";
            if (item.codigo !== codigoSemFonte) {
                item.codigo = codigoSemFonte;
                item.detalhe = existeFonte
                    ? "A revisão permanece aberta: existe um registo operacional, mas não há metadados de financiamento nem reserva no ledger para provar a sua resolução."
                    : "A revisão permanece aberta: não existe operação ou pedido persistido que permita provar a resolução. É necessária investigação humana.";
                item.atualizadaEmMs = Date.now();
                db.auditar?.({
                    tenantId: item.tenantId,
                    acao: "FINANCIAL_REVIEW_SOURCE_RECORD_MISSING",
                    financialOperationId: item.financialOperationId,
                    operationId: item.operationId || null
                });
                alterou = true;
            }
            chavesActivas.add(key);
            continue;
        }

        item.estado = "RESOLVIDO";
        item.resolvidaEmMs = Date.now();
        item.resolucao = "A reconciliação voltou a validar a operação e a reserva; não foi forçada qualquer captura/libertação manual.";
        item.atualizadaEmMs = item.resolvidaEmMs;
        db.auditar?.({ tenantId: item.tenantId, acao: "FINANCIAL_REVIEW_RESOLVED_BY_RECONCILIATION", financialOperationId: item.financialOperationId, operationId: item.operationId || null, codigo: item.codigo });
        alterou = true;
    }
    if(alterou)db.save();
    return resumo;
}

module.exports = {
    preverDisponibilidade,
    preverDisponibilidadePedido,
    criarPedido,
    listarPedidos,
    resolverRevisao,
    reprocessarPendentes,
    criarTransferencia,
    tarefasPendentes,
    iniciarTarefa,
    registrarResultado,
    listarOperacoes,
    reconciliarLeasesExpirados,
    reconciliarLiquidacoesFinanceiras,
    LEASE_DURACAO_MS
};

// Recupera liquidações pendentes no arranque; nunca inicia USSD.
try { reconciliarLiquidacoesFinanceiras(); }
catch (error) { console.error("Recuperação financeira exige revisão:", error?.message || error); }
