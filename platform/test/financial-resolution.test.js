"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createLedger } = require("../src/automation/services/ledgerService");
const { criarServico } = require("../src/automation/services/financialResolutionService");
const { assinaturaOperacoes } = require("../src/automation/services/financialSignature");
const { liquidarOperacoes } = require("../src/automation/services/operationSettlementService");

const T = "T-A";
const C = "CUS-1";
const FIN = "PED-1";

function cenario(estados, { reservar = true } = {}) {
  const ledger = createLedger();
  ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 3200, referenciaPagamento: "R1" });
  if (reservar) ledger.reservar({ tenantId: T, customerId: C, operationId: FIN, valorCentavos: 3200 });

  const operations = Object.fromEntries(estados.map((estado, i) => [
    `OP${i}`,
    { id: `OP${i}`, tenantId: T, pedidoId: FIN, financialOperationId: FIN, financialRequired: true, estado, megas: 100, seq: i + 1 }
  ]));
  const pedidos = { [FIN]: { id: FIN, tenantId: T, subOps: Object.keys(operations), financialRequired: true } };

  const db = {
    operations, pedidos,
    system: { financialReviewQueue: {
      [`${T}|${FIN}`]: { tenantId: T, financialOperationId: FIN, codigo: "RESULTADO_PARCIAL", estado: "PENDENTE_REVISAO", atualizadaEmMs: 1 }
    } },
    auditoria: [], saves: 0,
    auditar(x) { this.auditoria.push(x); },
    save() { this.saves += 1; }
  };

  return { ledger, db, svc: criarServico({ db, getLedger: () => ledger }) };
}

const pedir = (extra = {}) => ({ tenantId: T, financialOperationId: FIN, decisao: "CAPTURAR", motivo: "verificado no extracto M-Pesa", por: "admin", ...extra });

test("resultado parcial: capturar resolve, fecha a reserva e regista a decisão", () => {
  const { svc, ledger, db } = cenario(["CONCLUIDA", "FALHOU"]);
  const r = svc.resolver(pedir());

  assert.equal(r.ok, true);
  assert.equal(ledger.obterReserva({ tenantId: T, operationId: FIN }).estado, "CAPTURADA");
  assert.equal(r.entrada.estado, "RESOLVIDA");
  assert.equal(r.entrada.resolucao.por, "admin");
  assert.equal(db.auditoria.at(-1).acao, "FINANCIAL_REVIEW_RESOLVED");
  assert.ok(db.saves >= 1);
});

test("resultado parcial: libertar devolve o saldo ao cliente", () => {
  const { svc, ledger } = cenario(["CONCLUIDA", "FALHOU"]);
  svc.resolver(pedir({ decisao: "LIBERTAR" }));

  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 3200, reservadoCentavos: 0 });
});

test("exige motivo, autor e decisão válidos", () => {
  const { svc } = cenario(["CONCLUIDA", "FALHOU"]);

  assert.equal(svc.resolver(pedir({ motivo: "curto" })).code, "MOTIVO_OBRIGATORIO");
  assert.equal(svc.resolver(pedir({ por: "" })).code, "AUTOR_OBRIGATORIO");
  assert.equal(svc.resolver(pedir({ decisao: "APAGAR" })).code, "DECISAO_INVALIDA");
});

test("não resolve com operações ainda abertas", () => {
  for (const aberto of ["PENDENTE", "AGUARDANDO_EXECUCAO", "EXECUTANDO", "PENDENTE_REVISAO"]) {
    const { svc, ledger } = cenario(["CONCLUIDA", aberto]);
    assert.equal(svc.resolver(pedir()).code, "OPERACOES_AINDA_ABERTAS", aberto);
    assert.equal(ledger.obterReserva({ tenantId: T, operationId: FIN }).estado, "ATIVA", aberto);
  }
});

test("não contradiz o estado final das operações", () => {
  assert.equal(cenario(["CONCLUIDA", "CONCLUIDA"]).svc.resolver(pedir({ decisao: "LIBERTAR" })).code, "CONTRADIZ_OPERACOES");
  assert.equal(cenario(["FALHOU", "FALHOU"]).svc.resolver(pedir({ decisao: "CAPTURAR" })).code, "CONTRADIZ_OPERACOES");
});

test("reserva sem operação: só se pode libertar", () => {
  const sem = cenario([]);
  assert.equal(sem.svc.resolver(pedir({ decisao: "CAPTURAR" })).code, "CONTRADIZ_OPERACOES");
  assert.equal(sem.svc.resolver(pedir({ decisao: "LIBERTAR" })).ok, true);
});

test("segunda resolução da mesma entrada é recusada", () => {
  const { svc } = cenario(["CONCLUIDA", "FALHOU"]);
  svc.resolver(pedir());
  assert.equal(svc.resolver(pedir()).code, "JA_RESOLVIDA");
});

test("resolução repetida após falha entre ledger e fila é idempotente", () => {
  const { svc, ledger } = cenario(["CONCLUIDA", "FALHOU"]);
  ledger.capturar({ tenantId: T, operationId: FIN });

  const r = svc.resolver(pedir());
  assert.equal(r.ok, true);
  assert.equal(r.entrada.resolucao.movimento, null);
  assert.equal(ledger.movimentos(T, C).filter((m) => m.tipo === "CAPTURA").length, 1);
});

test("capturar uma reserva já libertada é recusado", () => {
  const { svc, ledger } = cenario(["CONCLUIDA", "FALHOU"]);
  ledger.libertar({ tenantId: T, operationId: FIN });

  assert.equal(svc.resolver(pedir()).code, "RESERVA_JA_FECHADA");
});

test("reconhecer só é permitido com a reserva já fechada", () => {
  const { svc, ledger } = cenario(["CONCLUIDA", "FALHOU"]);

  assert.equal(svc.resolver(pedir({ decisao: "RECONHECER" })).code, "RESERVA_ATIVA");
  ledger.capturar({ tenantId: T, operationId: FIN });
  assert.equal(svc.resolver(pedir({ decisao: "RECONHECER" })).ok, true);
});

test("entrada inexistente ou de outro Tenant devolve 404", () => {
  const { svc } = cenario(["CONCLUIDA", "FALHOU"]);

  assert.equal(svc.resolver(pedir({ tenantId: "T-B" })).status, 404);
  assert.equal(svc.resolver(pedir({ financialOperationId: "PED-X" })).status, 404);
});

test("depois de resolvida, a reconciliação não reabre o mesmo caso", () => {
  const { svc, ledger, db } = cenario(["CONCLUIDA", "FALHOU"]);
  svc.resolver(pedir());

  const resumo = liquidarOperacoes(db.operations, { ledger, pedidos: db.pedidos, fila: db.system.financialReviewQueue });
  assert.equal(resumo.inconsistencias.length, 0);
});

test("se uma operação mudar depois da resolução, a inconsistência volta a ser reportada", () => {
  const { svc, ledger, db } = cenario(["CONCLUIDA", "FALHOU"]);
  svc.resolver(pedir({ decisao: "LIBERTAR" }));

  const fila = db.system.financialReviewQueue;
  assert.equal(liquidarOperacoes(db.operations, { ledger, pedidos: db.pedidos, fila }).inconsistencias.length, 0);

  // Evidência tardia: a parte que tinha falhado afinal concluiu.
  db.operations.OP1.estado = "CONCLUIDA";
  const resumo = liquidarOperacoes(db.operations, { ledger, pedidos: db.pedidos, fila });

  assert.notEqual(assinaturaOperacoes(T, FIN, db.operations), fila[`${T}|${FIN}`].resolucao.assinatura);
  assert.equal(resumo.inconsistencias.length, 1);
  assert.equal(resumo.inconsistencias[0].codigo, "RESERVA_FECHADA_EM_SENTIDO_OPPOSTO");
});

test("sem resolução, o resultado parcial continua a ser reportado", () => {
  const { ledger, db } = cenario(["CONCLUIDA", "FALHOU"]);
  db.system.financialReviewQueue = {};

  const resumo = liquidarOperacoes(db.operations, { ledger, pedidos: db.pedidos, fila: db.system.financialReviewQueue });
  assert.equal(resumo.inconsistencias.length, 1);
  assert.equal(resumo.inconsistencias[0].codigo, "RESULTADO_PARCIAL");
});
