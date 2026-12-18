// ============================================================
// tenantRoutes.js — NOVO
//
// As 6 rotas abaixo foram confirmadas lendo diretamente o
// código do painel Tenant recuperado (index.html, 6/10/2026):
//
//   GET  /automation/tenants/:tenantId
//   GET  /automation/tenants/:tenantId/licenca
//   GET  /automation/tenants/:tenantId/device
//   GET  /automation/tenants/:tenantId/operacoes
//   GET  /automation/tenants/:tenantId/sims
//   POST /automation/tenants/:tenantId/transferir
//
// Não são inventadas — é o contrato real que o frontend já
// recuperado espera.
// ============================================================

const express = require("express");
const router = express.Router({ mergeParams: true });

const { autenticarTenant } = require("../middleware/auth");
const tenantService = require("../services/tenantService");
const simTelemetryService = require("../services/simTelemetryService");
const operationService = require("../services/operationService");
const deviceHealthService = require("../services/deviceHealthService");
const orderFulfillmentService = require("../services/orderFulfillmentService");
const customerIdentityService = require("../services/customerIdentityService");
const salesService = require("../../services/salesService");
const whatsappPaymentReviewService = require("../services/whatsappPaymentReviewService");
const walletService = require("../services/walletService");

router.use("/:tenantId", autenticarTenant);

router.get("/:tenantId", (req, res) => {
    const resumo = tenantService.resumoTenant(req.params.tenantId);

    if (!resumo) {
        return res.status(404).json({ ok: false, error: "Tenant não encontrado." });
    }

    res.json({ ok: true, tenant: resumo });
});

router.get("/:tenantId/licenca", (req, res) => {
    const licenca = tenantService.getLicenca(req.params.tenantId);

    if (!licenca) {
        return res.status(404).json({ ok: false, error: "Sem licença associada." });
    }

    res.json({ ok: true, licenca });
});

// Lista permitida: o Tenant App só recebe estes campos do dispositivo.
// Qualquer campo novo no device fica de fora até ser autorizado aqui.
const CAMPOS_PUBLICOS_DEVICE = ["id", "tenantId", "autorizado", "online", "registadoEmMs", "ultimoContactoMs"];

function deviceParaTenant(device) {
    const publico = {};
    for (const campo of CAMPOS_PUBLICOS_DEVICE) {
        if (device && device[campo] !== undefined) publico[campo] = device[campo];
    }
    return publico;
}

router.get("/:tenantId/saude", (req, res) => {
    res.json({ ok: true, saude: deviceHealthService.avaliarTenant(req.params.tenantId) });
});

router.get("/:tenantId/device", (req, res) => {
    const device = tenantService.getDeviceDoTenant(req.params.tenantId);

    if (!device) {
        // 404 é esperado pelo frontend (já recuperado) quando
        // ainda não há device associado — não é erro grave.
        return res.status(404).json({ ok: false, error: "Nenhum dispositivo associado." });
    }

    res.json({ ok: true, device: deviceParaTenant(device) });
});

function operacaoParaTenant(operacao) {
    const { claimToken, claimDeviceId, leaseExpiresAtMs, ...publica } = operacao;
    return publica;
}

router.get("/:tenantId/operacoes", (req, res) => {
    const operacoes = operationService.listarOperacoes(req.params.tenantId).map(operacaoParaTenant);
    res.json({ ok: true, operacoes });
});

router.get("/:tenantId/whatsapp/orders", (req, res) => {
    const tenantId = req.params.tenantId;
    // Os groupIds são derivados da associação persistida do Tenant autenticado.
    // O pedido nunca pode indicar o tenant nem escolher grupos por conta própria.
    const grupos = customerIdentityService.listarGruposDoTenant(tenantId);
    const groupIds = grupos.map(group => group.groupId);
    const operacoes = new Map(
        operationService.listarOperacoes(tenantId).map(operation => [operation.id, operation])
    );
    const pedidos = salesService.listarPedidosAutomationPorGrupos(groupIds).map(pedido => ({
        ...pedido,
        estadoOperacao: pedido.operationId
            ? (operacoes.get(pedido.operationId)?.estado || "NAO_ENCONTRADA")
            : null
    }));

    res.json({
        ok: true,
        total: pedidos.length,
        gruposAssociados: grupos.length,
        pedidos
    });
});

/**
 * Revisão humana de pagamento de pedidos WhatsApp pertencentes a este Tenant.
 * A autenticação vem da chave Tenant; groupId, sender e referência são sempre
 * recuperados do pedido persistido, nunca confiados ao corpo do cliente.
 */
router.post("/:tenantId/whatsapp/orders/:orderId/payment-review", (req, res) => {
    const resultado = whatsappPaymentReviewService.reverPedidoWhatsApp(
        req.params.tenantId,
        req.params.orderId,
        req.body?.decisao,
        req.body?.motivo
    );
    if (resultado.error) {
        return res.status(resultado.status || 409).json({
            ok: false,
            code: resultado.code || "PAYMENT_REVIEW_FAILED",
            error: resultado.error
        });
    }
    res.json(resultado);
});

router.get("/:tenantId/sims", (req, res) => {
    const sims = simTelemetryService.listarSimsDoTenant(req.params.tenantId);

    if (sims.length === 0) {
        // Mesmo tratamento do device: 404 esperado, sem SIMs
        // ainda reportados — o painel trata isto como
        // "SEM TELEMETRIA", nunca inventa dados.
        return res.status(404).json({ ok: false, error: "Nenhum SIM reportado ainda." });
    }

    res.json({ ok: true, sims });
});

// Pré-verificação sem criar operação nem reservar recursos. O cliente só deve
// receber instruções de pagamento quando a capacidade estiver disponível.
router.post("/:tenantId/disponibilidade", (req, res) => {
    const tenantId = req.params.tenantId;
    const device = tenantService.getDeviceDoTenant(tenantId);
    if (!device) {
        return res.json({
            ok: true,
            disponivel: false,
            codigo: "DEVICE_NOT_ASSOCIATED",
            motivo: "Nenhum Android Agent está associado ao Tenant."
        });
    }

    const megas = Number(req.body?.megas);
    const destino = String(req.body?.destino || "").replace(/\D/g, "");
    const resultado = operationService.preverDisponibilidade(
        tenantId,
        device.id,
        megas,
        destino
    );

    res.json({ ok: true, ...resultado });
});

// A rota histórica já não pode criar transferências sem pagamento verificado.
// Para cumprir um pedido, o corpo deve conter apenas o ID de um pedido pago.
router.post("/:tenantId/transferir", (req, res) => {
    const tenantId = req.params.tenantId;
    const orderId = String(req.body?.orderId || "").trim();
    if (!orderId) {
        return res.status(402).json({
            ok: false,
            code: "PAYMENT_REQUIRED",
            error: "Não é possível transferir diretamente. Primeiro crie o pedido, valide o pagamento e envie o orderId."
        });
    }

    const resultado = orderFulfillmentService.cumprirPedidoPago(orderId, tenantId);
    if (resultado.error) {
        const status = resultado.status || (
            resultado.code === "ORDER_NOT_FOUND" ? 404 : 409
        );
        return res.status(status).json({ ok: false, ...resultado });
    }
    res.json(resultado);
});

router.post("/:tenantId/store-orders/:orderId/fulfill", (req, res) => {
    const resultado = orderFulfillmentService.cumprirPedidoPago(
        req.params.orderId,
        req.params.tenantId
    );
    if (resultado.error) {
        const status = resultado.status || (
            resultado.code === "ORDER_NOT_FOUND" ? 404 : 409
        );
        return res.status(status).json({ ok: false, ...resultado });
    }
    res.json(resultado);
});

router.get("/:tenantId/pedidos", (req, res) => {
    res.json({ ok: true, pedidos: operationService.listarPedidos(req.params.tenantId) });
});

// Gestão da loja pública do tenant. O tenantId vem da rota autenticada;
// nunca é aceite do corpo do pedido.
// Extrato e saldos de carteira, sempre limitados ao Tenant autenticado.
router.get("/:tenantId/carteiras", (req, res) => {
    const result = walletService.listarClientesDoTenant(req.params.tenantId);
    if (result.error) return res.status(404).json({ ok: false, error: result.error });
    res.json(result);
});

router.get("/:tenantId/carteiras/:customerId", (req, res) => {
    const result = walletService.consultarCarteira(req.params.tenantId, req.params.customerId);
    if (result.error) return res.status(404).json({ ok: false, error: result.error });
    res.json(result);
});

const storefrontService = require("../services/storefrontService");

router.get("/:tenantId/storefront", (req, res) => {
    res.json({ ok: true, loja: storefrontService.getStoreByTenant(req.params.tenantId) });
});

router.put("/:tenantId/storefront", (req, res) => {
    const result = storefrontService.configurarLoja(req.params.tenantId, req.body || {});
    if (result.error) return res.status(400).json({ ok: false, error: result.error });
    res.json(result);
});

router.get("/:tenantId/products", (req, res) => {
    res.json({ ok: true, produtos: storefrontService.listarProdutos(req.params.tenantId, true) });
});

router.post("/:tenantId/products", (req, res) => {
    const result = storefrontService.criarProduto(req.params.tenantId, req.body || {});
    if (result.error) return res.status(400).json({ ok: false, error: result.error });
    res.status(201).json(result);
});

router.patch("/:tenantId/products/:productId", (req, res) => {
    const result = storefrontService.atualizarProduto(req.params.tenantId, req.params.productId, req.body || {});
    if (result.error) return res.status(404).json({ ok: false, error: result.error });
    res.json(result);
});

router.get("/:tenantId/store-orders", (req, res) => {
    res.json({ ok: true, pedidos: storefrontService.listarPedidos(req.params.tenantId) });
});
router.post("/:tenantId/store-orders/:orderId/payment-review", (req, res) => {
    const tenantId = req.params.tenantId;
    const orderId = String(req.params.orderId || "");
    const order = storefrontService.listarPedidos(tenantId).find(item => item.id === orderId);

    if (!order) {
        return res.status(404).json({
            ok: false,
            code: "ORDER_NOT_FOUND",
            error: "Pedido não encontrado para este Tenant."
        });
    }
    if (order.pagamentoEstado !== "PENDENTE_VERIFICACAO") {
        return res.status(409).json({
            ok: false,
            code: "ORDER_ALREADY_REVIEWED",
            error: "Este pedido já recebeu uma decisão de pagamento. A decisão não pode ser substituída."
        });
    }

    const decisao = String(req.body?.decisao || "").toUpperCase();
    if (!["CONFIRMADO", "REJEITADO"].includes(decisao)) {
        return res.status(400).json({
            ok: false,
            code: "INVALID_PAYMENT_DECISION",
            error: "A decisão deve ser CONFIRMADO ou REJEITADO."
        });
    }

    const motivo = String(req.body?.motivo || "").trim();
    if (motivo.length < 5) {
        return res.status(400).json({
            ok: false,
            code: "REVIEW_REASON_REQUIRED",
            error: "Registe como verificou o pagamento (mínimo 5 caracteres)."
        });
    }

    const result = storefrontService.resolverPagamento(
        orderId,
        decisao,
        motivo,
        req.body?.referencia,
        "tenant"
    );
    if (result.error) {
        return res.status(result.status || 400).json({ ok: false, ...result });
    }

    // Só uma confirmação manual efectivamente guardada pode iniciar o
    // fulfillment. Uma rejeição nunca cria operação ou tarefa USSD.
    const fulfillment = decisao === "CONFIRMADO"
        ? orderFulfillmentService.cumprirPedidoPago(orderId, tenantId)
        : null;

    res.json({ ...result, fulfillment });
});



// Associação de grupos: o Tenant gera um código temporário;
// o Bot só conclui a associação depois de observar esse código no grupo.
router.post("/:tenantId/whatsapp/groups/pairing", (req, res) => {
    const result = customerIdentityService.criarCodigoAssociacaoGrupo(
        req.params.tenantId,
        req.body?.ttlMs
    );
    if (result.error) return res.status(400).json({ ok: false, error: result.error });
    res.status(201).json(result);
});

router.get("/:tenantId/whatsapp/groups", (req, res) => {
    res.json({
        ok: true,
        grupos: customerIdentityService.listarGruposDoTenant(req.params.tenantId)
    });
});

router.delete("/:tenantId/whatsapp/groups/:groupId", (req, res) => {
    const result = customerIdentityService.removerGrupo(req.params.tenantId, req.params.groupId);
    if (result.error) return res.status(404).json({ ok: false, error: result.error });
    res.json(result);
});

module.exports = router;
