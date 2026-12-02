"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-storefront-preflight-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.AUTOMATION_ALLOW_EXECUTION = "true";
process.env.AUTOMATION_ALLOWED_DESTINATIONS = "841234567";
process.env.SIM_TELEMETRY_STALE_MIN = "30";
process.env.DEVICE_OFFLINE_AFTER_SEC = "120";

const db = require("../src/automation/database/automationDb");
const tenantService = require("../src/automation/services/tenantService");
const telemetry = require("../src/automation/services/simTelemetryService");
const operations = require("../src/automation/services/operationService");
const fulfillment = require("../src/automation/services/orderFulfillmentService");
const storefrontService = require("../src/automation/services/storefrontService");
const storefrontRoutes = require("../src/automation/routes/storefrontRoutes");

const app = express();
app.use(express.json());
app.use("/api/storefront", storefrontRoutes);

let server;
let baseUrl;
let sequence = 0;

test.before(async () => {
    await new Promise((resolve, reject) => {
        server = app.listen(0, "127.0.0.1", resolve);
        server.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test("pedido grande fixa o SIM de cada parte e não faz fallback quando o SIM planeado fica indisponível", () => {
    const fixture = prepararLoja({ quotaMB: 15000, quantidadeMB: 15000, segundoSimMB: 7500 });
    const criado = operations.criarPedido(
        fixture.tenant.id,
        fixture.device.id,
        15000,
        "841234567"
    );
    assert.equal(criado.error, undefined);

    const pedido = Object.values(db.pedidos).find(item => item.tenantId === fixture.tenant.id);
    assert.ok(pedido);
    const primeira = db.operations[pedido.subOps[0]];
    const segunda = db.operations[pedido.subOps[1]];

    assert.equal(primeira.simSlot, 0);
    assert.equal(primeira.simId, `${fixture.device.id}-SLOT0`);
    assert.equal(segunda.simSlot, 1);
    assert.equal(segunda.simId, `${fixture.device.id}-SLOT1`);
    assert.equal(segunda.estado, "PENDENTE");

    const tarefa = Object.values(db.pendingTasks).find(item => item.opId === primeira.id);
    assert.ok(tarefa);
    const claim = operations.iniciarTarefa(fixture.device.id, tarefa.id);
    assert.equal(claim.ok, true);

    // O SIM2 do pedido fica sem telemetria antes de a segunda parte avançar.
    const sim1 = db.sims[`${fixture.device.id}-SLOT1`];
    sim1.atualizadoEmMs = Date.now() - 31 * 60 * 1000;
    sim1.internetTransferivelAtualizadoEmMs = Date.now() - 31 * 60 * 1000;

    const resultado = operations.registrarResultado(tarefa.id, {
        deviceId: fixture.device.id,
        claimToken: claim.claimToken,
        simId: tarefa.simId,
        simSlot: tarefa.simSlot,
        subscriptionId: tarefa.subscriptionId,
        saldoAntesMB: 15000,
        saldoDepoisMB: 7500,
        sucessoRedeReportado: true,
        logBruto: "Transferência confirmada no SIM1."
    });
    assert.equal(resultado.estado, "CONCLUIDA");

    // O SIM1 ainda tem 7.500 MB livres; a parte não pode migrar para ele.
    const sim0 = telemetry.obterSimOperacional(fixture.device.id, 0);
    assert.equal(sim0.internetTransferivelMB, 7500);
    assert.equal(telemetry.escolherSimElegivel(fixture.tenant.id, fixture.device.id, 7500, 10).slot, 0);

    assert.equal(segunda.estado, "PENDENTE");
    assert.equal(segunda.simSlot, 1);
    assert.equal(segunda.simId, `${fixture.device.id}-SLOT1`);
    assert.equal(
        Object.values(db.pendingTasks).some(item => item.opId === segunda.id),
        false
    );
});

test("quotas das partes pendentes com SIM fixado ficam reservadas contra outros pedidos", () => {
    const fixture = prepararLoja({ quotaMB: 15000, quantidadeMB: 15000 });
    const criado = operations.criarPedido(
        fixture.tenant.id,
        fixture.device.id,
        15000,
        "841234567"
    );
    assert.equal(criado.error, undefined);

    const pedido = Object.values(db.pedidos).find(item => item.tenantId === fixture.tenant.id);
    const segunda = db.operations[pedido.subOps[1]];
    assert.equal(segunda.simSlot, 0);
    assert.equal(segunda.simId, `${fixture.device.id}-SLOT0`);

    // A primeira parte tem uma tarefa e a segunda já reserva o saldo restante.
    assert.equal(
        telemetry.escolherSimElegivel(fixture.tenant.id, fixture.device.id, 100, 10),
        null
    );
});

test.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
});

function prepararLoja({ quotaMB = 1000, quantidadeMB = 500, segundoSimMB = null, paymentActive = true } = {}) {
    sequence += 1;
    const tenant = tenantService.criarTenant({ nome: `Tenant Loja Preflight ${sequence}` });
    const device = tenantService.registrarDevice(tenant.id, `device-storefront-preflight-${sequence}`);
    const license = tenantService.gerarCodigoLicenca(30);
    assert.equal(tenantService.ativarLicenca(tenant.id, license.codigo).ok, true);
    tenantService.marcarContactoDevice(device.id);

    assert.equal(telemetry.registrarStatus(tenant.id, device.id, {
        slot: 0,
        operadora: "Vodacom Moçambique",
        internetMB: null,
        internetTransferivelMB: quotaMB,
        subscriptionId: 1000 + sequence * 10
    }).ok, true);

    if (segundoSimMB !== null) {
        assert.equal(telemetry.registrarStatus(tenant.id, device.id, {
            slot: 1,
            operadora: "Vodacom",
            internetMB: null,
            internetTransferivelMB: segundoSimMB,
            subscriptionId: 1001 + sequence * 10
        }).ok, true);
    }

    const slug = `storefront-preflight-${sequence}`;
    assert.equal(storefrontService.configurarLoja(tenant.id, {
        slug,
        nome: "Loja de Teste",
        publicado: true,
        metodosPagamento: [{
            id: "mpesa-teste",
            tipo: "MPESA",
            nome: "M-Pesa",
            conta: "841111111",
            titular: "Loja de Teste",
            ativo: paymentActive
        }]
    }).error, undefined);

    const product = storefrontService.criarProduto(tenant.id, {
        nome: `${quantidadeMB} MB Teste`,
        precoMT: 20,
        quantidadeMB,
        categoria: "MENSAL",
        ativo: true
    });
    assert.equal(product.error, undefined);

    return { tenant, device, slug, product: product.produto };
}

async function criarPedido(fixture, key, extra = {}) {
    return fetch(`${baseUrl}/api/storefront/${fixture.slug}/orders`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-idempotency-key": key
        },
        body: JSON.stringify({
            nome: "Cliente Teste",
            telefone: "861234567",
            destino: "+258 84 123 4567",
            paymentMethodId: "mpesa-teste",
            items: [{ productId: fixture.product.id, quantity: 1 }],
            ...extra
        })
    });
}

test("checkout público só cria pedido depois de confirmar capacidade e método de pagamento", async () => {
    const fixture = prepararLoja({ quotaMB: 1000, quantidadeMB: 500 });
    const response = await criarPedido(fixture, "storefront-preflight-valid-001");

    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.pedido.pagamentoEstado, "PENDENTE_VERIFICACAO");
    assert.equal(body.pedido.pagamentoMetodo.id, "mpesa-teste");
    assert.equal(body.pedido.telefone, "861234567");
    assert.equal(body.pedido.destino, "841234567");
    assert.equal(Object.values(db.pendingTasks).filter(task => task.tenantId === fixture.tenant.id).length, 0);

    const savedOrder = db.storeOrders[body.pedido.id];
    savedOrder.pagamentoEstado = "CONFIRMADO_MANUALMENTE";
    db.save();
    const delivered = fulfillment.cumprirPedidoPago(savedOrder.id, fixture.tenant.id);
    assert.equal(delivered.error, undefined);
    const operation = Object.values(db.operations).find(item => item.tenantId === fixture.tenant.id);
    assert.ok(operation);
    assert.equal(operation.destino, "841234567");
    assert.equal(Object.values(db.pendingTasks).filter(task => task.tenantId === fixture.tenant.id).length, 1);
});

test("checkout público bloqueia pedido quando não existe método de pagamento activo", async () => {
    const fixture = prepararLoja({ paymentActive: false });
    const before = Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length;

    const response = await criarPedido(fixture, "storefront-preflight-no-payment-method-001");
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, "PAYMENT_METHOD_UNAVAILABLE");
    assert.match(body.error, /nenhum método de pagamento activo/);
    assert.equal(
        Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length,
        before
    );
});

test("checkout público não cria pedido nem apresenta pagamento quando a quota é insuficiente", async () => {
    const fixture = prepararLoja({ quotaMB: 200, quantidadeMB: 500 });
    const ordersBefore = Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length;

    const response = await criarPedido(fixture, "storefront-preflight-insufficient-001");
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, "SIM_MENSAL_NAO_ELEGIVEL");
    assert.match(body.error, /quota mensal transferível livre/);
    assert.equal(
        Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length,
        ordersBefore
    );
    assert.equal(Object.values(db.pendingTasks).filter(task => task.tenantId === fixture.tenant.id).length, 0);
});

test("pré-verificação distribui pedido grande por dois SIMs sem ultrapassar 10 GB por parte", () => {
    const fixture = prepararLoja({ quotaMB: 7500, quantidadeMB: 7500, segundoSimMB: 7500 });
    const result = operations.preverDisponibilidadePedido(
        fixture.tenant.id,
        fixture.device.id,
        15000,
        "841234567"
    );

    assert.equal(result.disponivel, true);
    assert.equal(result.totalPartes, 2);
});

test("pré-verificação recusa pedido grande quando só um SIM não cobre todas as partes", () => {
    const fixture = prepararLoja({ quotaMB: 10000, quantidadeMB: 15000 });
    const result = operations.preverDisponibilidadePedido(
        fixture.tenant.id,
        fixture.device.id,
        15000,
        "841234567"
    );

    assert.equal(result.disponivel, false);
    assert.equal(result.codigo, "SIM_MENSAL_NAO_ELEGIVEL");
});

test("retry idempotente devolve o pedido registado mesmo que a capacidade já tenha mudado", async () => {
    const fixture = prepararLoja({ quotaMB: 1000, quantidadeMB: 500 });
    const key = "storefront-preflight-idempotent-001";
    const first = await criarPedido(fixture, key);
    assert.equal(first.status, 201);
    const firstBody = await first.json();

    const sim = Object.values(db.sims).find(item => item.deviceId === fixture.device.id);
    sim.internetTransferivelAtualizadoEmMs = Date.now() - 31 * 60 * 1000;
    tenantService.marcarContactoDevice(fixture.device.id);

    const repeated = await criarPedido(fixture, key);
    assert.equal(repeated.status, 200);
    const repeatedBody = await repeated.json();
    assert.equal(repeatedBody.idempotente, true);
    assert.equal(repeatedBody.pedido.id, firstBody.pedido.id);
    assert.equal(Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length, 1);

    const conflict = await criarPedido(fixture, key, { destino: "851234567" });
    assert.equal(conflict.status, 409);
    const conflictBody = await conflict.json();
    assert.equal(conflictBody.code, "IDEMPOTENCY_CONFLICT");
});

test("checkout não aceita destino ou produto sem capacidade operacional", async () => {
    const fixture = prepararLoja({ quotaMB: 1000, quantidadeMB: 500 });
    const invalid = await criarPedido(fixture, "storefront-preflight-invalid-001", {
        destino: "861234567"
    });
    assert.equal(invalid.status, 409);
    const body = await invalid.json();
    assert.equal(body.code, "PEDIDO_INVALIDO");
    assert.equal(Object.values(db.storeOrders).filter(order => order.tenantId === fixture.tenant.id).length, 0);
});
