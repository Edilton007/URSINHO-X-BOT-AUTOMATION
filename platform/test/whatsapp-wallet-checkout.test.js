"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-whatsapp-wallet-"));
let groupCounter = 0;
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.SALES_DB_FILE = path.join(temp, "sales.json");

const tenantService = require("../src/automation/services/tenantService");
const identity = require("../src/automation/services/customerIdentityService");
const storefront = require("../src/automation/services/storefrontService");
const wallet = require("../src/automation/services/walletService");
const operation = require("../src/automation/services/operationService");
const fulfillment = require("../src/automation/services/orderFulfillmentService");
const db = require("../src/automation/database/automationDb");
const checkout = require("../src/automation/services/whatsappWalletCheckoutService");

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

function setup(precoMT, depositoMT) {
    const tenant = tenantService.criarTenant({ nome: "Wallet WhatsApp" });
    const license = tenantService.gerarCodigoLicenca(30);
    tenantService.ativarLicenca(tenant.id, license.codigo);
    const testIndex = groupCounter++;
    tenantService.registrarDevice(tenant.id, "device-wallet-" + testIndex);

    const groupId = "123456789-123456789" + testIndex + "@g.us";
    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    identity.associarGrupoPorCodigo(groupId, "Grupo wallet", pairing.codigo);
    const sender = "258841234567@s.whatsapp.net";
    identity.atualizarMembroGrupo(groupId, sender, "Cliente Wallet", true);

    storefront.configurarLoja(tenant.id, { publicado: false });
    const product = storefront.criarProduto(tenant.id, {
        nome: "Pacote 10 GB", quantidadeMB: 10240, precoMT,
        categoria: "MENSAL", validadeDias: 30
    }).produto;
    const contact = identity.registarContacto(sender, "Cliente Wallet", false);
    wallet.depositarCarteira({
        tenantId: tenant.id, customerId: contact.cliente.id,
        valorCentavos: Math.round(depositoMT * 100),
        referenciaPagamento: "DEP-" + tenant.id,
        metodoPagamento: "EMOLA", pagamentoVerificado: true,
        por: "ADM", motivo: "SMS de pagamento validado no teste."
    });
    return { tenant, groupId, sender, product, customerId: contact.cliente.id };
}

test("saldo insuficiente é detectado sem criar pedido ou operação", () => {
    const data = setup(175, 50);
    const oldPreflight = operation.preverDisponibilidade;
    operation.preverDisponibilidade = () => ({ disponivel: true, codigo: "CAPACIDADE_CONFIRMADA" });
    try {
        const result = checkout.processarCompraComCarteira({
            groupId: data.groupId, sender: data.sender, pushName: "Cliente Wallet",
            destino: "841234567", productId: data.product.id, idempotencyKey: "WA-TEST-INSUFFICIENT"
        });
        assert.equal(result.status, "SALDO_INSUFICIENTE");
        assert.equal(Object.keys(db.storeOrders || {}).length, 0);
    } finally {
        operation.preverDisponibilidade = oldPreflight;
    }
});

test("saldo suficiente cria pedido de carteira e delega a execução ao serviço de fulfillment", () => {
    const data = setup(175, 200);
    const oldPreflight = operation.preverDisponibilidade;
    const oldFulfillment = fulfillment.cumprirPedidoPago;
    let receivedOrderId = null;
    operation.preverDisponibilidade = () => ({ disponivel: true, codigo: "CAPACIDADE_CONFIRMADA" });
    fulfillment.cumprirPedidoPago = (orderId, tenantId) => {
        receivedOrderId = orderId;
        assert.equal(tenantId, data.tenant.id);
        return { ok: true, fulfillmentStatus: "AGUARDANDO_RECURSOS", operationIds: ["OP-TEST"] };
    };
    try {
        const result = checkout.processarCompraComCarteira({
            groupId: data.groupId, sender: data.sender, pushName: "Cliente Wallet",
            destino: "841234567", productId: data.product.id, idempotencyKey: "WA-TEST-SUFFICIENT"
        });
        assert.equal(result.ok, true);
        assert.equal(result.status, "AGUARDANDO_RECURSOS");
        assert.equal(result.orderId, receivedOrderId);
        const order = db.storeOrders[result.orderId];
        assert.equal(order.customerId, data.customerId);
        assert.equal(order.pagamentoMetodo.tipo, "CARTEIRA_INTERNA");
        assert.equal(order.pagamentoEstado, "RESERVA_CARTEIRA_PENDENTE");
    } finally {
        operation.preverDisponibilidade = oldPreflight;
        fulfillment.cumprirPedidoPago = oldFulfillment;
    }
});
