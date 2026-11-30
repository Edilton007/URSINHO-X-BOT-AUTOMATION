"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-payment-fulfillment-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.AUTOMATION_ALLOW_EXECUTION = "false";
process.env.AUTOMATION_ALLOWED_DESTINATIONS = "841234567";

const db = require("../src/automation/database/automationDb");
const tenantService = require("../src/automation/services/tenantService");
const storefrontService = require("../src/automation/services/storefrontService");
const fulfillmentService = require("../src/automation/services/orderFulfillmentService");
const operationService = require("../src/automation/services/operationService");

test.after(() => {
    fs.rmSync(temp, { recursive: true, force: true });
});

let sequenciaTeste = 0;

function criarPedidoDeTeste({ quantidadeMB = 250, categoria = "MENSAL", validadeDias = 30 } = {}) {
    sequenciaTeste += 1;
    const tenant = tenantService.criarTenant({ nome: `Tenant Pagamentos ${sequenciaTeste}` });
    const device = tenantService.registrarDevice(tenant.id, `device-payment-test-${sequenciaTeste}`);
    assert.equal(device.error, undefined);

    const license = tenantService.gerarCodigoLicenca(30);
    assert.equal(license.error, undefined);
    assert.equal(tenantService.ativarLicenca(tenant.id, license.codigo).ok, true);

    const lojaResult = storefrontService.configurarLoja(tenant.id, {
        slug: `payment-fulfillment-test-${sequenciaTeste}`,
        publicado: true,
        metodosPagamento: [
            { id: "mpesa-principal", tipo: "MPESA", conta: "841111111", titular: "Tenant" }
        ]
    });
    assert.equal(lojaResult.error, undefined);

    const produtoResult = storefrontService.criarProduto(tenant.id, {
        nome: "Pacote mensal de teste",
        precoMT: 50,
        quantidadeMB,
        categoria,
        validadeDias,
        ativo: true
    });
    assert.equal(produtoResult.error, undefined);

    const pedidoResult = storefrontService.criarPedidoPublico(
        `payment-fulfillment-test-${sequenciaTeste}`,
        {
            nome: "Cliente Teste",
            telefone: "+258 84 123 4567",
            items: [{ productId: produtoResult.produto.id, quantity: 1 }],
            paymentMethodId: "mpesa-principal"
        },
        "payment-fulfillment-key-01"
    );
    assert.equal(pedidoResult.error, undefined);

    return { tenant, order: pedidoResult.pedido };
}

test("pedido sem pagamento confirmado não cria operação telecom", () => {
    const { tenant, order } = criarPedidoDeTeste();
    const antes = Object.keys(db.operations).length;

    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(result.error, "A transferência só pode ser criada depois da confirmação do pagamento.");
    assert.equal(result.code, "PAYMENT_NOT_CONFIRMED");
    assert.equal(result.status, 402);
    assert.equal(Object.keys(db.operations).length, antes);
});

test("pagamento confirmado cria uma única operação e pedidos repetidos são idempotentes", () => {
    const { tenant, order } = criarPedidoDeTeste();
    const payment = storefrontService.resolverPagamento(
        order.id,
        "CONFIRMADO",
        "Comprovativo verificado",
        "TX-TEST-001",
        "admin"
    );
    assert.equal(payment.error, undefined);
    assert.equal(payment.pedido.pagamentoEstado, "CONFIRMADO_MANUALMENTE");

    const antes = Object.keys(db.operations).length;
    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(result.ok, true);
    assert.equal(result.idempotente, false);
    assert.equal(result.fulfillmentStatus, "AGUARDANDO_RECURSOS");
    assert.ok(result.operationId);
    assert.equal(Object.keys(db.operations).length, antes + 1);
    assert.equal(result.operacao.externalOrderId, order.id);
    assert.deepEqual(result.operacao.pacotesSnapshot, [{
        productId: order.items[0].productId,
        nome: order.items[0].nome,
        quantidadeMB: 250,
        categoria: "MENSAL",
        validadeDias: 30,
        quantity: 1,
        precoUnitarioMT: 50,
        totalMT: 50
    }]);
    assert.deepEqual(order.fulfillmentPacotesSnapshot, result.operacao.pacotesSnapshot);

    const repetido = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    assert.equal(repetido.ok, true);
    assert.equal(repetido.idempotente, true);
    assert.equal(repetido.operationId, result.operationId);
    assert.equal(Object.keys(db.operations).length, antes + 1);
});


test("pedido grande preserva o snapshot comercial em cada suboperação", () => {
    const { tenant, order } = criarPedidoDeTeste({ quantidadeMB: 15000, categoria: "MENSAL", validadeDias: 30 });
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-LARGE", "admin");

    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    assert.equal(result.ok, true);
    assert.equal(result.pedido.megasSolicitados, 15000);
    assert.equal(result.pedido.pacotesSnapshot[0].categoria, "MENSAL");
    assert.equal(result.pedido.pacotesSnapshot[0].validadeDias, 30);
    assert.equal(result.pedido.externalOrderId, order.id);

    const parent = Object.values(db.pedidos).find(item => item.externalOrderId === order.id);
    assert.ok(parent);
    assert.deepEqual(parent.pacotesSnapshot, order.fulfillmentPacotesSnapshot);
    assert.equal(parent.subOps.length, 2);

    for (const operationId of parent.subOps) {
        const suboperation = db.operations[operationId];
        assert.equal(suboperation.externalOrderId, order.id);
        assert.deepEqual(suboperation.pacotesSnapshot, order.fulfillmentPacotesSnapshot);
    }
});

test("pedido legado com pacote personalizado sem validade não gera operação telecom", () => {
    const { tenant, order } = criarPedidoDeTeste({
        quantidadeMB: 500,
        categoria: "MENSAL",
        validadeDias: 30
    });
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-CUSTOM", "admin");

    // Simula uma encomenda antiga ou dados persistidos de forma inconsistente.
    // A criação de novos produtos personalizados sem validade já é bloqueada
    // na Loja; o fulfillment mantém uma segunda barreira para dados legados.
    order.items[0].categoria = "PERSONALIZADO";
    order.items[0].validadeDias = null;
    db.save();

    const operationsBefore = Object.keys(db.operations).length;
    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(result.code, "INVALID_ORDER_PACKAGES");
    assert.match(result.error, /validade explícita/);
    assert.equal(Object.keys(db.operations).length, operationsBefore);
    assert.equal(order.fulfillmentStatus, "REVISAO_NECESSARIA");
});


test("estado de fulfillment acompanha o estado real da operação ao listar pedidos", () => {
    const { tenant, order } = criarPedidoDeTeste();
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-STATE", "admin");
    const created = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    assert.equal(created.fulfillmentStatus, "AGUARDANDO_RECURSOS");

    const operation = db.operations[created.operationId];
    operation.estado = "CONCLUIDA";
    db.save();

    const tenantOrders = storefrontService.listarPedidos(tenant.id);
    assert.equal(tenantOrders[0].fulfillmentStatus, "CONCLUIDO");
    assert.ok(tenantOrders[0].fulfillmentCompletedAtMs);

    operation.estado = "FALHOU";
    db.save();
    const masterOrders = storefrontService.todosPedidos();
    assert.equal(masterOrders[0].fulfillmentStatus, "FALHOU");
});

test("recupera PROCESSANDO quando a operação já foi persistida sem duplicar", () => {
    const { tenant, order } = criarPedidoDeTeste();
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-RECOVER", "admin");
    const first = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    assert.equal(first.ok, true);

    // Simula queda depois de a operação ter sido persistida, mas antes de o
    // orderId comercial receber operationId/operationIds.
    order.fulfillmentStatus = "PROCESSANDO";
    order.operationId = null;
    order.operationIds = [];
    db.save();

    const operationsBefore = Object.keys(db.operations).length;
    const recovered = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(recovered.ok, true);
    assert.equal(recovered.idempotente, true);
    assert.equal(recovered.reconciliado, true);
    assert.equal(recovered.operationId, first.operationId);
    assert.equal(order.fulfillmentStatus, "AGUARDANDO_RECURSOS");
    assert.equal(Object.keys(db.operations).length, operationsBefore);
});

test("PROCESSANDO sem operação persistida passa para revisão sem repetir", () => {
    const { tenant, order } = criarPedidoDeTeste();
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-ORPHAN", "admin");
    order.fulfillmentStatus = "PROCESSANDO";
    db.save();

    const operationsBefore = Object.keys(db.operations).length;
    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(result.code, "FULFILLMENT_RECOVERY_REQUIRED");
    assert.equal(result.status, 409);
    assert.equal(order.fulfillmentStatus, "REVISAO_NECESSARIA");
    assert.equal(Object.keys(db.operations).length, operationsBefore);
});



test("pedido grande legado recupera todas as partes pelo pedidoId da primeira operação", () => {
    const { tenant, order } = criarPedidoDeTeste({ quantidadeMB: 15000, categoria: "MENSAL", validadeDias: 30 });
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-LEGACY-LINK", "admin");
    const created = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    const parent = Object.values(db.pedidos).find(item => item.externalOrderId === order.id);
    assert.ok(parent);
    assert.equal(parent.subOps.length, 2);

    // Simula registo anterior ao metadado externalOrderId: o pedido comercial
    // conhecia apenas a primeira operação; as partes continuam ligadas pelo pedidoId.
    parent.externalOrderId = null;
    order.operationId = parent.subOps[0];
    order.operationIds = [parent.subOps[0]];
    for (const operationId of parent.subOps) {
        delete db.operations[operationId].externalOrderId;
        db.operations[operationId].estado = "CONCLUIDA";
    }
    db.save();

    const listed = storefrontService.listarPedidos(tenant.id)[0];
    assert.equal(listed.fulfillmentStatus, "CONCLUIDO");
    assert.deepEqual(listed.operationIds, parent.subOps);
});

test("operação ausente impede que suboperações restantes sejam reportadas como concluídas", () => {
    const { tenant, order } = criarPedidoDeTeste({ quantidadeMB: 15000, categoria: "MENSAL", validadeDias: 30 });
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-MISSING-PART", "admin");
    const created = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    const parent = Object.values(db.pedidos).find(item => item.externalOrderId === order.id);
    assert.ok(parent);
    assert.equal(parent.subOps.length, 2);

    for (const operationId of parent.subOps) {
        db.operations[operationId].estado = "CONCLUIDA";
    }
    delete db.operations[parent.subOps[1]];
    db.save();

    const listed = storefrontService.listarPedidos(tenant.id)[0];
    assert.equal(listed.fulfillmentStatus, "REVISAO_NECESSARIA");
    assert.match(listed.fulfillmentError, /suboperações associadas/);
    assert.notEqual(listed.fulfillmentStatus, "CONCLUIDO");
});


test("pedido grande é idempotente por externalOrderId e recusa snapshot comercial diferente", () => {
    const { tenant, order } = criarPedidoDeTeste({
        quantidadeMB: 15000,
        categoria: "MENSAL",
        validadeDias: 30
    });
    storefrontService.resolverPagamento(
        order.id,
        "CONFIRMADO",
        "Comprovativo verificado",
        "TX-TEST-LARGE-IDEMPOTENCY",
        "admin"
    );

    const created = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);
    assert.equal(created.ok, true);
    const operationsBefore = Object.keys(db.operations).length;
    const tasksBefore = Object.keys(db.pendingTasks).length;
    const deviceId = db.tenants[tenant.id].deviceId;
    const metadata = {
        externalOrderId: order.id,
        paymentReference: "TX-TEST-LARGE-IDEMPOTENCY",
        paymentOperator: "MPESA",
        origem: "STOREFRONT",
        pacotesSnapshot: order.fulfillmentPacotesSnapshot
    };

    const repeated = operationService.criarPedido(
        tenant.id,
        deviceId,
        15000,
        "841234567",
        metadata
    );
    assert.equal(repeated.idempotente, true);
    assert.equal(repeated.pedido.id, created.pedido.id);
    assert.deepEqual(repeated.pedido.pacotesSnapshot, order.fulfillmentPacotesSnapshot);
    assert.equal(Object.keys(db.operations).length, operationsBefore);
    assert.equal(Object.keys(db.pendingTasks).length, tasksBefore);

    const changedSnapshot = [{
        ...order.fulfillmentPacotesSnapshot[0],
        categoria: "SEMANAL",
        validadeDias: 7
    }];
    const conflict = operationService.criarPedido(
        tenant.id,
        deviceId,
        15000,
        "841234567",
        { ...metadata, pacotesSnapshot: changedSnapshot }
    );
    assert.equal(conflict.code, "EXTERNAL_ORDER_CONFLICT");
    assert.equal(Object.keys(db.operations).length, operationsBefore);
    assert.equal(Object.keys(db.pendingTasks).length, tasksBefore);
});

test("destino fora do padrão Vodacom 84/85 não é convertido em operação", () => {
    const { tenant, order } = criarPedidoDeTeste();
    storefrontService.resolverPagamento(order.id, "CONFIRMADO", "Comprovativo verificado", "TX-TEST-002", "admin");
    order.telefone = "861234567";

    const antes = Object.keys(db.operations).length;
    const result = fulfillmentService.cumprirPedidoPago(order.id, tenant.id);

    assert.equal(result.code, "INVALID_VODACOM_DESTINATION");
    assert.equal(Object.keys(db.operations).length, antes);
});

test("estado de revisão nunca é apresentado como simples falta de recursos", () => {
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("PENDENTE_REVISAO"),
        "PENDENTE_REVISAO"
    );
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("AGUARDANDO_EXECUCAO"),
        "EM_PROCESSAMENTO"
    );
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("PENDENTE"),
        "AGUARDANDO_RECURSOS"
    );
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("CONCLUIDA", ["PENDENTE_REVISAO"]),
        "PENDENTE_REVISAO"
    );
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("CONCLUIDA"),
        "CONCLUIDO"
    );
    assert.equal(
        fulfillmentService.classificarEstadoFulfillment("FALHOU"),
        "FALHOU"
    );
});
