// Rotas exclusivas do administrador da plataforma.
const express = require("express");
const router = express.Router();

const { autenticarAdmin } = require("../middleware/auth");
const tenantService = require("../services/tenantService");
const operationService = require("../services/operationService");
const storefrontService = require("../services/storefrontService");
const orderFulfillmentService = require("../services/orderFulfillmentService");
const db = require("../database/automationDb");
const walletService = require("../services/walletService");
const financialReviewService = require("../services/financialReviewService");
const financialResolutionService = require("../services/financialResolutionService");

router.use(autenticarAdmin);

router.post("/tenants", (req, res) => {
    const { nome } = req.body || {};
    const tenant = tenantService.criarTenant({ nome });
    if (tenant.error) return res.status(400).json({ ok: false, error: tenant.error });
    res.status(201).json({ ok: true, tenant: {
        id: tenant.id, nome: tenant.nome, apiKey: tenant.apiKey, ativo: tenant.ativo, criadoEmMs: tenant.criadoEmMs
    }});
});

router.post("/licencas", (req, res) => {
    const { dias } = req.body || {};
    const limites = req.body?.limites && typeof req.body.limites === "object" ? req.body.limites : {};
    const temLimite = Object.prototype.hasOwnProperty.call(limites, "gruposWhatsApp") ||
        Object.prototype.hasOwnProperty.call(req.body || {}, "limiteGrupos");
    const limiteGrupos = Object.prototype.hasOwnProperty.call(limites, "gruposWhatsApp")
        ? limites.gruposWhatsApp
        : (Object.prototype.hasOwnProperty.call(req.body || {}, "limiteGrupos") ? req.body.limiteGrupos : 3);
    if (!(limiteGrupos === null || (Number.isSafeInteger(limiteGrupos) && limiteGrupos >= 1 && limiteGrupos <= 1000))) {
        return res.status(400).json({ ok: false, error: "limites.gruposWhatsApp deve ser um inteiro entre 1 e 1000, ou null para ilimitado." });
    }
    const plano = String(req.body?.plano || (temLimite ? "PERSONALIZADA" : "LEGACY-3-GRUPOS")).trim().slice(0, 40);
    const quantidade = req.body?.quantidade === undefined ? 1 : Number(req.body.quantidade);
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 100) {
        return res.status(400).json({ ok: false, error: "A quantidade deve estar entre 1 e 100." });
    }
    const licencas = [];
    for (let i = 0; i < quantidade; i++) {
        const licenca = tenantService.gerarCodigoLicenca(dias);
        if (licenca.error) return res.status(400).json({ ok: false, error: licenca.error });
        licenca.plano = plano;
        licenca.limites = { ...(licenca.limites || {}), gruposWhatsApp: limiteGrupos };
        db.auditar?.({ acao: "LICENCA_PERMISSOES_DEFINIDAS", codigo: licenca.codigo, plano, limites: licenca.limites });
        db.save();
        licencas.push(licenca);
    }
    res.status(201).json({ ok: true, total: licencas.length, licencas, licenca: licencas[0] });
});

router.get("/licencas", (req, res) => {
    const licencas = tenantService.listarCodigosLicenca();
    res.json({ ok: true, total: licencas.length, licencas });
});

router.delete("/licencas/:codigo", (req, res) => {
    const result = tenantService.revogarCodigoLicenca(req.params.codigo, "admin");
    if (result.error) return res.status(result.status || 400).json({ ok: false, error: result.error });
    res.json(result);
});

router.post("/tenants/:tenantId/devices", (req, res) => {
    const { deviceId } = req.body || {};
    if (!deviceId) return res.status(400).json({ ok: false, error: "deviceId em falta." });

    const device = tenantService.registrarDevice(req.params.tenantId, String(deviceId));
    if (device.error) return res.status(400).json({ ok: false, error: device.error });
    res.status(201).json({ ok: true, device: {
        id: device.id, tenantId: device.tenantId, apiKey: device.apiKey,
        autorizado: device.autorizado, registadoEmMs: device.registadoEmMs
    }});
});

router.post("/tenants/:tenantId/ativar-licenca", (req, res) => {
    const { codigo } = req.body || {};
    const resultado = tenantService.ativarLicenca(req.params.tenantId, codigo);
    if (resultado.error) return res.status(400).json({ ok: false, error: resultado.error });
    res.json({ ok: true, licenca: resultado.licenca });
});

// Fila de operações que exigem decisão humana. Apenas ADMIN_API_KEY pode consultar/resolver.
router.get("/tenants/:tenantId/revisoes", (req, res) => {
    const tenant = tenantService.getTenant(req.params.tenantId);
    if (!tenant) return res.status(404).json({ ok: false, error: "Tenant não encontrado." });

    const operacoes = operationService.listarOperacoes(req.params.tenantId)
        .filter((op) => op.estado === "PENDENTE_REVISAO");
    res.json({ ok: true, total: operacoes.length, operacoes });
});

// Visão global do Master/Admin. Campos secretos nunca são devolvidos nas listagens.
router.get("/overview", (req, res) => {
    const tenants = Object.values(db.tenants || {});
    const operations = Object.values(db.operations || {});
    const devices = Object.values(db.devices || {});
    const sims = Object.values(db.sims || {});
    const orders = Object.values(db.storeOrders || {});
    res.json({ ok: true, overview: {
        tenants: tenants.length,
        tenantsAtivos: tenants.filter(t => t.ativo !== false).length,
        devices: devices.length,
        devicesAutorizados: devices.filter(d => d.autorizado !== false).length,
        simsReportados: sims.length,
        operacoes: operations.length,
        operacoesEmExecucao: operations.filter(o => o.estado === "EXECUTANDO").length,
        operacoesEmRevisao: operations.filter(o => o.estado === "PENDENTE_REVISAO").length,
        pedidosLoja: orders.length,
        pagamentosPendentes: orders.filter(o => o.pagamentoEstado === "PENDENTE_VERIFICACAO").length
    }});
});

router.get("/tenants", (req, res) => {
    const tenants = Object.values(db.tenants || {}).map(t => {
        const licenca = t.licencaId ? db.licenseCodes[t.licencaId] : null;
        const device = t.deviceId ? db.devices[t.deviceId] : null;
        return {
            id: t.id, nome: t.nome, ativo: t.ativo !== false,
            criadoEmMs: t.criadoEmMs, licenca: licenca ? {
                codigo: licenca.codigo, estado: licenca.estado, expiraEmMs: licenca.expiraEmMs
            } : null,
            device: device ? { id: device.id, autorizado: device.autorizado !== false, ultimoContactoMs: device.ultimoContactoMs } : null
        };
    }).sort((a, b) => (b.criadoEmMs || 0) - (a.criadoEmMs || 0));
    res.json({ ok: true, tenants });
});

router.patch("/tenants/:tenantId/status", (req, res) => {
    const tenant = tenantService.getTenant(req.params.tenantId);
    if (!tenant) return res.status(404).json({ ok: false, error: "Tenant não encontrado." });
    if (typeof req.body?.ativo !== "boolean") return res.status(400).json({ ok: false, error: "Informe ativo como boolean." });
    tenant.ativo = req.body.ativo;
    db.auditar?.({ tenantId: tenant.id, acao: "TENANT_STATUS_ALTERADO", ativo: tenant.ativo, por: "admin" });
    db.save();
    res.json({ ok: true, tenant: { id: tenant.id, nome: tenant.nome, ativo: tenant.ativo } });
});

router.patch("/devices/:deviceId/status", (req, res) => {
    const device = db.devices[req.params.deviceId];
    if (!device) return res.status(404).json({ ok: false, error: "Device não encontrado." });
    if (typeof req.body?.autorizado !== "boolean") return res.status(400).json({ ok: false, error: "Informe autorizado como boolean." });
    device.autorizado = req.body.autorizado;
    db.auditar?.({ tenantId: device.tenantId, acao: "DEVICE_STATUS_ALTERADO", deviceId: device.id, autorizado: device.autorizado, por: "admin" });
    db.save();
    res.json({ ok: true, device: { id: device.id, tenantId: device.tenantId, autorizado: device.autorizado } });
});

router.get("/reviews", (req, res) => {
    const operacoes = Object.values(db.operations || {}).filter(o => o.estado === "PENDENTE_REVISAO")
        .sort((a, b) => (b.atualizadaEmMs || 0) - (a.atualizadaEmMs || 0));
    res.json({ ok: true, total: operacoes.length, operacoes });
});

router.get("/store-orders", (req, res) => {
    res.json({ ok: true, pedidos: storefrontService.todosPedidos() });
});

router.post("/store-orders/:orderId/payment-review", (req, res) => {
    const { decisao, motivo, referencia } = req.body || {};
    const orderId = String(req.params.orderId || "");
    const order = storefrontService.todosPedidos().find(item => item.id === orderId);

    if (!order) {
        return res.status(404).json({ ok: false, code: "ORDER_NOT_FOUND", error: "Pedido não encontrado." });
    }
    if (order.pagamentoEstado !== "PENDENTE_VERIFICACAO") {
        return res.status(409).json({
            ok: false,
            code: "ORDER_ALREADY_REVIEWED",
            error: "Este pedido já recebeu uma decisão de pagamento. A decisão não pode ser substituída."
        });
    }
    if (!["CONFIRMADO", "REJEITADO"].includes(String(decisao || "").toUpperCase())) {
        return res.status(400).json({
            ok: false,
            code: "INVALID_PAYMENT_DECISION",
            error: "A decisão deve ser CONFIRMADO ou REJEITADO."
        });
    }

    const decisaoNormalizada = String(decisao).toUpperCase();
    const result = storefrontService.resolverPagamento(orderId, decisaoNormalizada, motivo, referencia, "admin");
    if (result.error) return res.status(result.status || 400).json({ ok: false, error: result.error });

    // Só uma confirmação registada pelo serviço de pagamentos pode iniciar
    // o fulfillment telecom. Rejeições nunca criam tarefas USSD.
    const fulfillment = decisaoNormalizada === "CONFIRMADO"
        ? orderFulfillmentService.cumprirPedidoPago(orderId, result.pedido.tenantId)
        : null;

    res.json({ ...result, fulfillment });
});

router.post("/tenants/:tenantId/operacoes/:opId/revisao", (req, res) => {
    const resultado = operationService.resolverRevisao(
        req.params.tenantId,
        req.params.opId,
        req.body || {},
        "admin"
    );

    if (resultado.error) {
        const status = resultado.code === "OPERACAO_NAO_ENCONTRADA" ? 404
            : resultado.code === "NAO_ESTA_EM_REVISAO" ? 409
            : 400;
        return res.status(status).json({ ok: false, code: resultado.code, error: resultado.error });
    }

    res.json({ ok: true, operacao: resultado.operacao });
});


// Consulta administrativa do histórico de auditoria do tenant.
// A rota permanece protegida pelo middleware ADMIN_API_KEY acima.
router.get("/tenants/:tenantId/auditoria", (req, res) => {
    const tenant = tenantService.getTenant(req.params.tenantId);
    if (!tenant) return res.status(404).json({ ok: false, error: "Tenant não encontrado." });
    const auditoria = (db.auditoria || [])
        .filter((item) => item.tenantId === req.params.tenantId)
        .slice(-200)
        .reverse();
    res.json({ ok: true, auditoria });
});

router.get("/financial-reviews", (req, res) => {
    const revisoes = financialReviewService.listar({ incluirResolvidas: String(req.query?.incluirResolvidas || "") === "true" });
    res.json({ ok: true, total: revisoes.length, revisoes });
});
router.post("/financial-reviews/:tenantId/:financialOperationId/reconcile", (req, res) => {
    const result = financialReviewService.reconciliar({ tenantId: req.params.tenantId, financialOperationId: req.params.financialOperationId, por: "admin", motivo: req.body?.motivo || "" });
    if (result.error) return res.status(result.status || 400).json({ ok: false, ...result });
    res.json(result);
});
// Decisão humana (CAPTURAR, LIBERTAR ou RECONHECER) para casos que o sistema
// não decide sozinho. Exige motivo e nunca contradiz o estado das operações.
router.post("/financial-reviews/:tenantId/:financialOperationId/resolve", (req, res) => {
    const result = financialResolutionService.resolver({
        tenantId: req.params.tenantId,
        financialOperationId: req.params.financialOperationId,
        decisao: req.body?.decisao,
        motivo: req.body?.motivo,
        por: "admin"
    });
    if (result.error) return res.status(result.status || 400).json({ ok: false, code: result.code, error: result.error });
    res.json(result);
});
router.get("/wallets/:tenantId/customers", (req, res) => {
    const result = walletService.listarClientesDoTenant(req.params.tenantId);
    if (result.error) return res.status(result.code === "TENANT_NOT_FOUND" ? 404 : 400).json({ ok: false, ...result });
    res.json(result);
});
router.get("/wallets/:tenantId/:customerId", (req, res) => {
    const result = walletService.consultarCarteira(req.params.tenantId, req.params.customerId);
    if (result.error) return res.status(result.code === "TENANT_NOT_FOUND" || result.code === "CUSTOMER_NOT_LINKED" ? 404 : 400).json({ ok: false, ...result });
    res.json(result);
});
router.post("/wallets/deposits", (req, res) => {
    const result = walletService.depositarCarteira({ tenantId: req.body?.tenantId, customerId: req.body?.customerId, valorCentavos: req.body?.valorCentavos, referenciaPagamento: req.body?.referenciaPagamento, metodoPagamento: req.body?.metodoPagamento, pagamentoVerificado: req.body?.pagamentoVerificado, por: "admin", motivo: req.body?.motivo });
    if (result.error) {
        const status = result.code === "CUSTOMER_NOT_LINKED" || result.code === "TENANT_NOT_FOUND" ? 404 : result.code === "IDEMPOTENCY_CONFLICT" ? 409 : 400;
        return res.status(status).json({ ok: false, ...result });
    }
    res.status(result.repetido ? 200 : 201).json(result);
});

module.exports = router;
