"use strict";

// Ponta a ponta com os serviços reais (operationService, ledger, fila financeira):
// um pedido financiado com várias partes, resultado parcial, decisão manual do
// administrador e reconciliação que não reabre o caso resolvido.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-manual-resolution-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.AUTOMATION_LEDGER_FILE = path.join(temp, "ledger.json");
process.env.AUTOMATION_BACKUP_INTERVAL_MIN = "99999";

const db = require("../src/automation/database/automationDb");
const settlement = require("../src/automation/services/operationSettlementService");
const operationService = require("../src/automation/services/operationService");
const resolution = require("../src/automation/services/financialResolutionService");

const ledger = settlement.obterLedger();

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

function montarPedido(sufixo, estados) {
  const tenantId = `TENANT-E2E-${sufixo}`;
  const customerId = `CUSTOMER-E2E-${sufixo}`;
  const pedidoId = `PED-E2E-${sufixo}`;

  ledger.depositar({ tenantId, customerId, valorCentavos: 6000, referenciaPagamento: `MPESA-E2E-${sufixo}` });
  ledger.reservar({ tenantId, customerId, operationId: pedidoId, valorCentavos: 6000 });

  const subOps = [];
  estados.forEach((estado, i) => {
    const id = `OP-E2E-${sufixo}-${i + 1}`;
    subOps.push(id);
    db.operations[id] = {
      id, tenantId, pedidoId, seq: i + 1, totalPartes: estados.length,
      financialOperationId: pedidoId, financialRequired: true,
      financialCustomerId: customerId, financialAmountCentavos: 6000,
      estado, megas: 5000
    };
  });

  db.pedidos[pedidoId] = {
    id: pedidoId, tenantId, subOps, megasSolicitados: 5000 * estados.length,
    financialRequired: true, financialCustomerId: customerId, financialAmountCentavos: 6000
  };
  db.save();

  return { tenantId, customerId, pedidoId, key: `${tenantId}|${pedidoId}` };
}

const pedir = (p, extra = {}) => ({
  tenantId: p.tenantId, financialOperationId: p.pedidoId, decisao: "CAPTURAR",
  motivo: "extracto da operadora confirma a parte entregue", por: "admin", ...extra
});

const pendentes = (tenantId) =>
  Object.values(db.system.financialReviewQueue).filter((x) => x.tenantId === tenantId && x.estado === "PENDENTE_REVISAO");

test("resultado parcial entra na fila, o admin captura e a reconciliação não reabre", () => {
  const p = montarPedido("PARCIAL", ["CONCLUIDA", "FALHOU"]);

  operationService.reconciliarLiquidacoesFinanceiras();
  assert.equal(db.system.financialReviewQueue[p.key].estado, "PENDENTE_REVISAO");
  assert.equal(db.system.financialReviewQueue[p.key].codigo, "RESULTADO_PARCIAL");
  assert.equal(ledger.obterReserva({ tenantId: p.tenantId, operationId: p.pedidoId }).estado, "ATIVA");

  const r = resolution.resolver(pedir(p));
  assert.equal(r.ok, true);
  assert.equal(ledger.obterReserva({ tenantId: p.tenantId, operationId: p.pedidoId }).estado, "CAPTURADA");
  assert.equal(db.system.financialReviewQueue[p.key].estado, "RESOLVIDA");
  assert.equal(db.system.financialReviewQueue[p.key].resolucao.decisao, "CAPTURAR");

  for (let i = 0; i < 3; i += 1) operationService.reconciliarLiquidacoesFinanceiras();

  assert.equal(db.system.financialReviewQueue[p.key].estado, "RESOLVIDA");
  assert.equal(pendentes(p.tenantId).length, 0);
  assert.deepEqual(ledger.saldo(p.tenantId, p.customerId), { disponivelCentavos: 0, reservadoCentavos: 0 });
});

test("libertar devolve o saldo ao cliente e o caso fica fechado", () => {
  const p = montarPedido("LIBERTAR", ["CONCLUIDA", "FALHOU"]);
  operationService.reconciliarLiquidacoesFinanceiras();

  assert.equal(resolution.resolver(pedir(p, { decisao: "LIBERTAR" })).ok, true);
  operationService.reconciliarLiquidacoesFinanceiras();

  assert.deepEqual(ledger.saldo(p.tenantId, p.customerId), { disponivelCentavos: 6000, reservadoCentavos: 0 });
  assert.equal(pendentes(p.tenantId).length, 0);
});

test("evidência tardia depois da decisão reabre o caso e não mexe no dinheiro", () => {
  const p = montarPedido("TARDIA", ["CONCLUIDA", "FALHOU"]);
  operationService.reconciliarLiquidacoesFinanceiras();
  resolution.resolver(pedir(p, { decisao: "LIBERTAR" }));
  operationService.reconciliarLiquidacoesFinanceiras();
  assert.equal(pendentes(p.tenantId).length, 0);

  // A parte que se tinha dado como falhada afinal chegou ao cliente.
  db.operations[`OP-E2E-TARDIA-2`].estado = "CONCLUIDA";
  db.save();
  operationService.reconciliarLiquidacoesFinanceiras();

  const abertas = pendentes(p.tenantId);
  assert.equal(abertas.length, 1);
  assert.equal(abertas[0].codigo, "RESERVA_FECHADA_EM_SENTIDO_OPPOSTO");
  assert.deepEqual(ledger.saldo(p.tenantId, p.customerId), { disponivelCentavos: 6000, reservadoCentavos: 0 });
});

test("com uma parte ainda em execução ou em revisão a decisão é recusada e a reserva fica", () => {
  for (const aberto of ["EXECUTANDO", "PENDENTE_REVISAO", "AGUARDANDO_EXECUCAO"]) {
    const p = montarPedido(`ABERTO-${aberto}`, ["CONCLUIDA", aberto]);
    operationService.reconciliarLiquidacoesFinanceiras();
    const entrada = db.system.financialReviewQueue[p.key];
    if (entrada) {
      assert.equal(resolution.resolver(pedir(p)).code, "OPERACOES_AINDA_ABERTAS", aberto);
    }
    assert.equal(ledger.obterReserva({ tenantId: p.tenantId, operationId: p.pedidoId }).estado, "ATIVA", aberto);
  }
});

test("outro Tenant não resolve a entrada alheia", () => {
  const p = montarPedido("ISOLADO", ["CONCLUIDA", "FALHOU"]);
  operationService.reconciliarLiquidacoesFinanceiras();

  const r = resolution.resolver(pedir(p, { tenantId: "TENANT-E2E-OUTRO" }));
  assert.equal(r.status, 404);
  assert.equal(ledger.obterReserva({ tenantId: p.tenantId, operationId: p.pedidoId }).estado, "ATIVA");
});

test("a decisão sobrevive a um reinício: o estado vem do ficheiro, não da memória", () => {
  const p = montarPedido("REINICIO", ["CONCLUIDA", "FALHOU"]);
  operationService.reconciliarLiquidacoesFinanceiras();
  resolution.resolver(pedir(p));

  const emDisco = JSON.parse(fs.readFileSync(process.env.AUTOMATION_LEDGER_FILE, "utf8"));
  const capturas = emDisco.entries.filter((e) => e.tipo === "CAPTURA" && e.operationId === p.pedidoId);
  assert.equal(capturas.length, 1);
});
