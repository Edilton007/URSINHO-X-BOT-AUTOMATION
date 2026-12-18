const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const tenantService = require("../automation/services/tenantService");
const operationService = require("../automation/services/operationService");
const customerIdentityService = require("../automation/services/customerIdentityService");
const salesService = require("./salesService");
const storefrontService = require("../automation/services/storefrontService");
const packageAmountMatchService = require("../automation/services/packageAmountMatchService");

const TRACK_FILE = process.env.AUTOMATION_ORDERS_FILE
    ? path.resolve(process.env.AUTOMATION_ORDERS_FILE)
    : path.join(__dirname, "../database/automationOrders.json");
let monitorTimer = null;
let currentSocket = null;
let busy = false;
let warnedBadJson = false;

const { criarArmazem } = require("./safeJsonStore");

const trackStore = criarArmazem({
    file: TRACK_FILE,
    nome: "automationOrders.json",
    keep: 8,
    intervaloMs: 6 * 3600 * 1000,
    validar: (dados) => {
        if (dados.items !== undefined && !Array.isArray(dados.items)) throw new Error("items inválido");
    }
});

/**
 * Lê o acompanhamento. Se o ficheiro existir mas estiver ilegível (e sem
 * cópia válida), devolve broken:true e NÃO uma lista vazia, para que
 * nenhuma gravação posterior apague o histórico.
 */
function loadTrack() {
    const leitura = trackStore.ler();

    if (leitura.estado === "ausente") return { items: [], broken: false };

    if (leitura.estado === "ilegivel") {
        console.error("[AUTOMATION] automationOrders.json ilegível e sem cópia válida:", leitura.erro);
        return { items: [], broken: true };
    }

    const itens = Array.isArray(leitura.dados.items) ? leitura.dados.items : [];
    return { items: itens, broken: false };
}

function saveTrack(data) {
    if (data.broken) throw new Error("automationOrders.json está ilegível: gravação recusada para preservar os dados.");
    trackStore.gravar({ items: data.items });
}

function getGroupMappings() {
    const raw = String(process.env.AUTOMATION_GROUPS_JSON || "").trim();
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        if (!warnedBadJson) {
            warnedBadJson = true;
            console.error("[AUTOMATION] AUTOMATION_GROUPS_JSON não é JSON válido. A integração dos grupos permanece desligada.");
        }
        return {};
    }
}

function isAutomationEnabledForGroup(groupId) {
    const association = customerIdentityService.resolverTenantGrupo(groupId);

    // A associação persistida por pairing é a fonte preferencial.
    // Registos desativados/órfãos também bloqueiam o fluxo antigo,
    // em vez de permitir que uma venda manual anuncie uma entrega.
    if (association.ok || association.error) return true;

    // Compatibilidade temporária com grupos antigos configurados por ENV.
    const raw = String(process.env.AUTOMATION_GROUPS_JSON || "").trim();
    if (!raw) return false;
    const mappings = getGroupMappings();
    if (warnedBadJson) return true;
    return Object.prototype.hasOwnProperty.call(mappings, String(groupId || ""));
}

function getGroupMapping(groupId) {
    const association = customerIdentityService.resolverTenantGrupo(groupId);
    if (association.ok) return { tenantId: association.tenantId };
    if (association.error && association.code !== "GROUP_NOT_LINKED") {
        return { error: association.error };
    }

    // Fallback legado apenas quando nunca houve pairing persistido.
    const config = getGroupMappings()[String(groupId || "")];
    if (!config || typeof config !== "object") return null;
    const tenantId = String(config.tenantId || "").trim();
    const apiKey = String(config.apiKey || "").trim();
    if (!tenantId || !apiKey) return { error: "Mapeamento legado do grupo incompleto: tenantId/apiKey em falta." };
    if (!tenantService.autenticarTenant(tenantId, apiKey)) {
        return { error: "A apiKey configurada para este grupo não corresponde ao tenant." };
    }
    return { tenantId };
}

/**
 * Pré-verificação de disponibilidade a partir do grupo WhatsApp associado.
 * Não cria pedidos, operações, tarefas nem reservas de quota.
 */
function preverDisponibilidadePedido({ groupId, recipientNumber, megas }) {
    if (!groupId || !String(groupId).endsWith("@g.us")) {
        return { error: "Grupo WhatsApp inválido.", disponivel: false, codigo: "GROUP_INVALID" };
    }

    const mapping = getGroupMapping(groupId);
    if (!mapping) {
        return { error: "Este grupo não tem Tenant de Automation associado.", disponivel: false, codigo: "GROUP_NOT_LINKED" };
    }
    if (mapping.error) {
        return { error: mapping.error, disponivel: false, codigo: "GROUP_MAPPING_INVALID" };
    }

    const destino = String(recipientNumber || "").replace(/\D/g, "");
    const quantidade = Number(megas);
    if (!/^(?:258)?(?:84|85)\d{7}$/.test(destino) ||
        !Number.isInteger(quantidade) || quantidade < 100 || quantidade > 10240) {
        return {
            error: "Indica um número Vodacom 84/85 válido e uma quantidade inteira entre 100 e 10.240 MB.",
            disponivel: false,
            codigo: "REQUEST_INVALID"
        };
    }

    const tenantId = mapping.tenantId;
    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device) {
        return {
            disponivel: false,
            codigo: "DEVICE_NOT_ASSOCIATED",
            motivo: "O Tenant ainda não tem um Android Agent associado."
        };
    }

    const resultado = operationService.preverDisponibilidade(
        tenantId,
        device.id,
        quantidade,
        destino
    );

    return {
        ...resultado,
        tenantId,
        deviceId: device.id
    };
}

/**
 * Obtém preço e métodos de pagamento do Tenant associado ao grupo.
 * A configuração legada do grupo só é usada quando ainda não existe
 * uma loja Tenant; nunca mistura contas das duas fontes.
 */
function obterCheckoutGrupo({ groupId, megas }) {
    if (!groupId || !String(groupId).endsWith("@g.us")) {
        return { error: "Grupo WhatsApp inválido.", codigo: "GROUP_INVALID" };
    }

    const mapping = getGroupMapping(groupId);
    if (!mapping) return { error: "Grupo sem Tenant associado.", codigo: "GROUP_NOT_LINKED" };
    if (mapping.error) return { error: mapping.error, codigo: "GROUP_MAPPING_INVALID" };

    const tenantId = mapping.tenantId;
    const store = storefrontService.getStoreByTenant(tenantId);

    if (store) {
        const products = storefrontService.listarProdutos(tenantId, false)
            .filter(product => Number(product.quantidadeMB) === Number(megas));
        if (products.length !== 1) {
            return {
                error: products.length
                    ? "Há mais de um pacote com esta quantidade. O Tenant deve deixar apenas um pacote activo para esta quantidade."
                    : "O Tenant não tem um pacote activo com esta quantidade de Internet.",
                codigo: products.length ? "PACKAGE_AMBIGUOUS" : "PACKAGE_NOT_CONFIGURED",
                fonte: "TENANT"
            };
        }

        const metodosPagamento = (Array.isArray(store.metodosPagamento) ? store.metodosPagamento : [])
            .filter(method => method && method.ativo !== false && String(method.conta || method.numero || "").trim())
            .map(method => ({
                id: String(method.id || "").trim(),
                nome: String(method.nome || method.tipo || "Pagamento").trim(),
                tipo: String(method.tipo || "").trim().toUpperCase(),
                conta: String(method.conta || method.numero || "").trim(),
                banco: String(method.banco || "").trim(),
                titular: String(method.titular || "").trim(),
                instrucoes: String(method.instrucoes || "").trim()
            }));

        if (!metodosPagamento.length) {
            return {
                error: "A loja do Tenant ainda não tem métodos de pagamento activos.",
                codigo: "PAYMENT_METHODS_NOT_CONFIGURED",
                fonte: "TENANT"
            };
        }

        return {
            ok: true,
            fonte: "TENANT",
            loja: { nome: store.nome },
            produto: {
                id: products[0].id,
                nome: products[0].nome,
                quantidadeMB: products[0].quantidadeMB,
                categoria: products[0].categoria || "NAO_DEFINIDA",
                validadeDias: products[0].validadeDias ?? null,
                precoMT: products[0].precoMT
            },
            metodosPagamento
        };
    }

    // Compatibilidade para grupos antigos ainda sem loja associada no Tenant.
    const groupPayments = salesService.getPayments(groupId) || {};
    const legacyMethods = [
        ["mpesa", "M-Pesa"],
        ["emola", "e-Mola"],
        ["bim", "Banco"]
    ].map(([key, nome]) => {
        const account = groupPayments[key] || {};
        return {
            nome,
            tipo: key.toUpperCase(),
            conta: String(account.number || "").trim(),
            titular: String(account.name || "").trim(),
            instrucoes: ""
        };
    }).filter(method => method.conta);

    if (!legacyMethods.length) {
        return {
            error: "Não existem métodos de pagamento configurados para este grupo.",
            codigo: "PAYMENT_METHODS_NOT_CONFIGURED",
            fonte: "GRUPO_LEGADO"
        };
    }

    return {
        ok: true,
        fonte: "GRUPO_LEGADO",
        produto: null,
        tabela: String(salesService.getVendaIATabela(groupId) || "").trim(),
        metodosPagamento: legacyMethods
    };
}

function normalizarSnapshotPacotes(pacotes, megasSolicitados) {
    if (!Array.isArray(pacotes) || pacotes.length !== 1) {
        return { error: "O pedido WhatsApp precisa de exactamente um pacote comercial validado." };
    }

    const item = pacotes[0] || {};
    const quantidadeMB = Number(item.quantidadeMB);
    const quantity = Number(item.quantity);
    const categoria = String(item.categoria || "NAO_DEFINIDA").trim().toUpperCase();
    const validadeInput = item.validadeDias == null || item.validadeDias === ""
        ? null
        : Number(item.validadeDias);
    const validadeFixa = { DIARIO: 1, SEMANAL: 7, MENSAL: 30 };

    if (!Number.isSafeInteger(quantidadeMB) || quantidadeMB < 100 ||
        !Number.isSafeInteger(quantity) || quantity !== 1 ||
        quantidadeMB !== megasSolicitados) {
        return { error: "Quantidade do snapshot comercial não corresponde à transferência solicitada." };
    }
    if (Object.prototype.hasOwnProperty.call(validadeFixa, categoria)) {
        if (validadeInput !== validadeFixa[categoria]) {
            return { error: `A categoria ${categoria} exige validade de ${validadeFixa[categoria]} dia(s).` };
        }
    } else if (categoria === "PERSONALIZADO") {
        if (!Number.isSafeInteger(validadeInput) || validadeInput < 1 || validadeInput > 365) {
            return { error: "Pacote PERSONALIZADO sem validade explícita entre 1 e 365 dias." };
        }
    } else if (categoria === "NAO_DEFINIDA") {
        if (validadeInput !== null) {
            return { error: "Pacote NAO_DEFINIDA não pode ter validade implícita." };
        }
    } else {
        return { error: "Categoria comercial do pacote não reconhecida." };
    }

    const precoUnitarioMT = item.precoUnitarioMT == null || item.precoUnitarioMT === ""
        ? null
        : Number(item.precoUnitarioMT);
    const totalMT = item.totalMT == null || item.totalMT === ""
        ? null
        : Number(item.totalMT);
    if (precoUnitarioMT !== null && (!Number.isFinite(precoUnitarioMT) || precoUnitarioMT <= 0)) {
        return { error: "Preço do snapshot comercial inválido." };
    }
    if (totalMT !== null && (!Number.isFinite(totalMT) || totalMT <= 0)) {
        return { error: "Total do snapshot comercial inválido." };
    }

    return {
        pacotesSnapshot: [{
            productId: item.productId ? String(item.productId).slice(0, 100) : null,
            nome: String(item.nome || pacoteLabelFallback(item, quantidadeMB)).slice(0, 100),
            quantidadeMB,
            categoria,
            validadeDias: validadeInput,
            quantity,
            precoUnitarioMT,
            totalMT
        }]
    };
}

function pacoteLabelFallback(item, quantidadeMB) {
    return item.nome || `Pacote ${quantidadeMB} MB`;
}

/**
 * Só é chamado por .compra, que exige um administrador real.
 * Assim, o OCR do comprovativo nunca dispara uma transferência sozinho.
 */
function criarTransferenciaAprovada({
    groupId,
    customerJid,
    recipientNumber,
    paymentReference,
    paymentOperator,
    megas,
    pacote,
    pacotesSnapshot,
    approvedBy
}) {
    if (!groupId || !String(groupId).endsWith("@g.us")) return { error: "Grupo WhatsApp inválido." };
    if (!paymentReference) return { error: "Referência de pagamento em falta." };

    const mapping = getGroupMapping(groupId);
    if (!mapping) return { error: "Este grupo não tem tenant de Automation configurado." };
    if (mapping.error) return { error: mapping.error };

    const destino = String(recipientNumber || "").replace(/\D/g, "");
    const quantidade = Number(megas);
    if (!/^\d{9,12}$/.test(destino)) return { error: "Número para receber inválido." };
    if (!Number.isInteger(quantidade) || quantidade < 100 || quantidade > 10240) {
        return { error: "A automação aceita transferências inteiras entre 100 MB e 10.240 MB." };
    }

    const snapshot = normalizarSnapshotPacotes(pacotesSnapshot, quantidade);
    if (snapshot.error) return { error: snapshot.error, code: "PACKAGE_SNAPSHOT_INVALID" };

    const tenantId = mapping.tenantId;
    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device) return { error: "O tenant ainda não tem Android Agent autorizado." };

    // Se o histórico de acompanhamento estiver ilegível, não criar uma
    // transferência sem mecanismo confiável para acompanhar/notificar o cliente.
    const track = loadTrack();
    if (track.broken) {
        return { error: "O histórico automationOrders.json está ilegível e não foi possível restaurá-lo. A transferência não foi criada; restaure a base antes de repetir." };
    }

    const externalOrderId = "BOT-" + crypto
        .createHash("sha256")
        .update(`${groupId}|${paymentReference}`)
        .digest("hex")
        .slice(0, 32)
        .toUpperCase();

    const itemRegistado = track.items.find((item) => item.externalOrderId === externalOrderId);
    if (itemRegistado) {
        const operacaoAnterior = operationService.listarOperacoes(tenantId)
            .find((item) => item.externalOrderId === externalOrderId);
        const correspondenciaValida = operacaoAnterior &&
            operacaoAnterior.id === itemRegistado.operationId &&
            String(itemRegistado.recipientNumber) === destino &&
            Number(itemRegistado.megas) === quantidade &&
            String(itemRegistado.paymentOperator || "") === String(paymentOperator || "") &&
            String(itemRegistado.customerJid || "") === String(customerJid || "") &&
            (!Array.isArray(itemRegistado.pacotesSnapshot) ||
                JSON.stringify(itemRegistado.pacotesSnapshot) === JSON.stringify(snapshot.pacotesSnapshot));
        if (!correspondenciaValida) {
            return { error: "Existe um registo anterior desta referência, mas os dados não coincidem entre o Backend e o acompanhamento. A transferência foi bloqueada para evitar duplicação; exige revisão administrativa." };
        }
        return { operation: operacaoAnterior, externalOrderId, idempotente: true };
    }

    const operation = operationService.criarTransferencia(
        tenantId,
        device.id,
        quantidade,
        destino,
        {
            externalOrderId,
            paymentReference,
            paymentOperator,
            origem: "URSINHO_X_BOT_V2",
            grupoWhatsApp: groupId,
            clienteWhatsApp: customerJid || null,
            autorizadoPor: approvedBy || null,
            pacotesSnapshot: snapshot.pacotesSnapshot
        }
    );

    if (operation.error) return operation;

    const existing = track.items.find(item => item.externalOrderId === externalOrderId);
    if (!existing) {
        track.items.push({
            externalOrderId,
            operationId: operation.id,
            tenantId,
            groupId,
            customerJid: customerJid || null,
            recipientNumber: destino,
            paymentReference: String(paymentReference),
            paymentOperator: paymentOperator || null,
            megas: quantidade,
            packageLabel: pacote || `${quantidade} MB`,
            pacotesSnapshot: snapshot.pacotesSnapshot,
            createdAtMs: Date.now(),
            lastState: operation.estado,
            notifiedAtMs: null,
            notifiedState: null,
            sendingState: null,
            sendFailuresState: operation.estado,
            sendFailures: 0
        });
        saveTrack(track);
    }

    return { operation, externalOrderId, idempotente: operation.idempotente === true };
}

function buildFinalMessage(item, operation) {
    const packageLabel = item.packageLabel || `${item.megas} MB`;
    const base = `👤 Cliente: ${item.customerJid ? `@${String(item.customerJid).split("@")[0]}` : "Cliente"}\n📲 Destino: ${item.recipientNumber}\n📦 Pacote: ${packageLabel}\n🧾 Operação: ${operation.id}`;

    if (operation.estado === "CONCLUIDA") {
        return `╭━━━〔 URSINHO X AUTOMATION 〕━━━╮\n┃\n┃ ✅ TRANSFERÊNCIA CONCLUÍDA\n┃\n${base.split("\n").map(line => `┃ ${line}`).join("\n")}\n┃\n┃ O Backend confirmou a diferença real\n┃ do saldo antes/depois da execução.\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;
    }

    if (operation.estado === "FALHOU") {
        return `╭━━━〔 URSINHO X AUTOMATION 〕━━━╮\n┃\n┃ ❌ TRANSFERÊNCIA NÃO CONCLUÍDA\n┃\n${base.split("\n").map(line => `┃ ${line}`).join("\n")}\n┃\n┃ O Backend marcou a operação como FALHOU.\n┃ Não será anunciada como entregue.\n┃ Um administrador deve verificar o caso.\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;
    }

    if (operation.estado === "PENDENTE_REVISAO") {
        return `╭━━━〔 URSINHO X AUTOMATION 〕━━━╮\n┃\n┃ ⚠️ TRANSFERÊNCIA PENDENTE DE REVISÃO\n┃\n${base.split("\n").map(line => `┃ ${line}`).join("\n")}\n┃\n┃ A evidência não confirmou a quantidade\n┃ exata. Não marcar como entregue.\n┃ É necessária revisão administrativa.\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;
    }

    return null;
}

async function pollOnce() {
    try {
        operationService.reprocessarPendentes();
    } catch (error) {
        console.error("[AUTOMATION] Erro ao reprocessar pendentes:", error?.message || error);
    }

    if (busy || !currentSocket) return;
    busy = true;

    try {
        const track = loadTrack();

        if (track.broken) return;

        for (const item of track.items) {
            try {
                const operations = operationService.listarOperacoes(item.tenantId);
                const operation = operations.find(op => op.id === item.operationId);
                if (!operation) continue;

                if (item.lastState !== operation.estado) {
                    item.lastState = operation.estado;
                    if (item.sendFailuresState !== operation.estado) {
                        item.sendFailuresState = operation.estado;
                        item.sendFailures = 0;
                    }
                    saveTrack(track);
                }

                if (!["CONCLUIDA", "FALHOU", "PENDENTE_REVISAO"].includes(operation.estado)) continue;

                // Cada estado é anunciado uma vez após confirmação de envio.
                // Um estado posterior (ex.: revisão resolvida) gera nova mensagem.
                const jaNotificado = item.notifiedState || (item.notifiedAtMs ? "LEGADO" : null);
                if (jaNotificado === operation.estado) continue;
                if (jaNotificado === "LEGADO" && operation.estado === "PENDENTE_REVISAO") continue;
                const falhasNesteEstado = item.sendFailuresState === operation.estado ? (item.sendFailures || 0) : 0;
                if (falhasNesteEstado >= 5) continue;

                const message = buildFinalMessage(item, operation);
                if (!message) continue;

                const updates = operation.estado === "CONCLUIDA"
                    ? { status: "confirmado", deliveryStatus: "entregue", automationState: operation.estado, completedAt: Date.now() }
                    : operation.estado === "FALHOU"
                        ? { status: "cancelado", deliveryStatus: "falhou", automationState: operation.estado, completedAt: Date.now() }
                        : { status: "em_revisao", deliveryStatus: "pendente_revisao", automationState: operation.estado, completedAt: Date.now() };

                salesService.updateOrderByOperationId(item.groupId, item.operationId, updates);

                // Regista intenção de envio, mas só marca como notificado depois
                // de sendMessage concluir. Em caso de queda pode haver repetição,
                // mas não se perde silenciosamente uma confirmação.
                item.sendingState = operation.estado;
                item.sendFailuresState = operation.estado;
                saveTrack(track);

                try {
                    const mentions = item.customerJid ? [item.customerJid] : [];
                    await currentSocket.sendMessage(item.groupId, { text: message, mentions });
                    item.notifiedState = operation.estado;
                    item.notifiedAtMs = Date.now();
                    item.sendingState = null;
                    item.sendFailures = 0;
                    saveTrack(track);
                } catch (sendError) {
                    item.sendingState = operation.estado;
                    item.sendFailuresState = operation.estado;
                    item.sendFailures = falhasNesteEstado + 1;
                    saveTrack(track);
                    console.error("[AUTOMATION] Falha ao notificar o grupo:", sendError?.message || sendError);
                }
            } catch (itemError) {
                // Um pedido com problema não pode travar os outros.
                console.error(`[AUTOMATION] Erro no pedido ${item.operationId}:`, itemError?.message || itemError);
            }
        }
    } catch (error) {
        console.error("[AUTOMATION] Erro no monitor:", error?.message || error);
    } finally {
        busy = false;
    }
}

function startAutomationMonitor(sock) {
    if (sock) currentSocket = sock;
    if (monitorTimer) return;

    const interval = Math.max(10000, Number(process.env.AUTOMATION_MONITOR_INTERVAL_MS) || 30000);
    pollOnce().catch(() => {});
    monitorTimer = setInterval(() => pollOnce().catch(() => {}), interval);
    if (typeof monitorTimer.unref === "function") monitorTimer.unref();
    console.log(`[AUTOMATION] Monitor ligado (${interval} ms).`);
}


/**
 * Resolve o catálogo do Tenant associado ao grupo e procura pacotes
 * com preço exactamente igual ao valor recebido. Nunca debita carteira
 * nem cria uma operação; a confirmação do cliente continua obrigatória.
 */
function identificarPacotesPorValor({ groupId, valorMT, limiteAlternativas = 5 } = {}) {
    if (!groupId || !String(groupId).endsWith("@g.us")) {
        return {
            ok: false,
            code: "GROUP_INVALID",
            error: "Grupo WhatsApp inválido."
        };
    }

    const mapping = getGroupMapping(groupId);
    if (!mapping) {
        return {
            ok: false,
            code: "GROUP_NOT_LINKED",
            error: "Este grupo não tem Tenant associado."
        };
    }
    if (mapping.error) {
        return {
            ok: false,
            code: "GROUP_MAPPING_INVALID",
            error: mapping.error
        };
    }

    return packageAmountMatchService.resolverPacotesPorValor({
        tenantId: mapping.tenantId,
        valorMT,
        limiteAlternativas
    });
}

module.exports = {
    isAutomationEnabledForGroup,
    preverDisponibilidadePedido,
    obterCheckoutGrupo,
    identificarPacotesPorValor,
    criarTransferenciaAprovada,
    startAutomationMonitor,
    pollOnce
};
