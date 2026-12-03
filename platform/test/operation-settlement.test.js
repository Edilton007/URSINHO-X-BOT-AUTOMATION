"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createLedger } = require("../src/automation/services/ledgerService");
const { liquidarOperacoes } = require("../src/automation/services/operationSettlementService");

const T = "T-A";
const C = "cliente-1";

function cenario(estado, valor = 3100) {
  const ledger = createLedger();
  ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 3200, referenciaPagamento: "R1" });
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: valor });
  return { ledger, ops: { OP1: { id: "OP1", tenantId: T, estado } } };
}

test("CONCLUIDA captura a reserva", () => {
  const { ledger, ops } = cenario("CONCLUIDA");
  const r = liquidarOperacoes(ops, { ledger });

  assert.equal(r.capturadas, 1);
  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 100, reservadoCentavos: 0 });
});

test("FALHOU liberta a reserva e devolve o saldo", () => {
  const { ledger, ops } = cenario("FALHOU");
  const r = liquidarOperacoes(ops, { ledger });

  assert.equal(r.libertadas, 1);
  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 3200, reservadoCentavos: 0 });
});

test("PENDENTE_REVISAO, EXECUTANDO e restantes mantêm o saldo reservado", () => {
  for (const estado of ["PENDENTE_REVISAO", "EXECUTANDO", "AGUARDANDO_EXECUCAO", "PENDENTE", "CRIADA"]) {
    const { ledger, ops } = cenario(estado);
    const r = liquidarOperacoes(ops, { ledger });

    assert.equal(r.capturadas + r.libertadas, 0, estado);
    assert.equal(ledger.saldo(T, C).reservadoCentavos, 3100, estado);
  }
});

test("varredura repetida não captura nem liberta duas vezes", () => {
  const { ledger, ops } = cenario("CONCLUIDA");
  liquidarOperacoes(ops, { ledger });
  const segunda = liquidarOperacoes(ops, { ledger });

  assert.equal(segunda.capturadas, 0);
  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 100, reservadoCentavos: 0 });
  assert.equal(ledger.movimentos(T, C).filter((m) => m.tipo === "CAPTURA").length, 1);
});

test("operação sem reserva é ignorada sem erro", () => {
  const ledger = createLedger();
  const r = liquidarOperacoes({ OPX: { id: "OPX", tenantId: T, estado: "CONCLUIDA" } }, { ledger });

  assert.deepEqual(r, { capturadas: 0, libertadas: 0, inconsistencias: [], erros: [] });
});

test("operação CONCLUIDA com reserva já libertada vira inconsistência e não corrige sozinha", () => {
  const { ledger, ops } = cenario("FALHOU");
  liquidarOperacoes(ops, { ledger });
  ops.OP1.estado = "CONCLUIDA";

  const r = liquidarOperacoes(ops, { ledger });

  assert.equal(r.inconsistencias.length, 1);
  assert.equal(r.inconsistencias[0].operationId, "OP1");
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 3200);
});

test("operação de outro Tenant não liquida a reserva alheia", () => {
  const { ledger } = cenario("CONCLUIDA");
  const r = liquidarOperacoes({ OP1: { id: "OP1", tenantId: "T-B", estado: "CONCLUIDA" } }, { ledger });

  assert.equal(r.capturadas, 0);
  assert.equal(ledger.saldo(T, C).reservadoCentavos, 3100);
});

test("cache jaLiquidadas evita trabalho repetido", () => {
  const { ledger, ops } = cenario("CONCLUIDA");
  const cache = new Set();
  liquidarOperacoes(ops, { ledger, jaLiquidadas: cache });

  assert.ok(cache.has(`${T}|OP1`));
});
