"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const { createLedger, LedgerError, mtParaCentavos } = require("../src/automation/services/ledgerService");

const T = "T-A";
const C = "cliente-1";

function comDeposito(valor = 3200, ledger = createLedger()) {
  ledger.depositar({ tenantId: T, customerId: C, valorCentavos: valor, referenciaPagamento: "PP261202.2005.M24586" });
  return ledger;
}

function codigo(fn) {
  try { fn(); } catch (err) { return err.code; }
  return null;
}

test("converte MT para centavos sem erro de ponto flutuante", () => {
  assert.equal(mtParaCentavos(32), 3200);
  assert.equal(mtParaCentavos(0.1 + 0.2), 30);
});

test("deposito credita uma única vez mesmo com a mesma referência repetida 34 vezes", () => {
  const ledger = createLedger();
  let ultimo;

  for (let i = 0; i < 34; i += 1) {
    ultimo = ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 3200, referenciaPagamento: "REF1" });
  }

  assert.equal(ultimo.repetido, true);
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 3200);
  assert.equal(ledger.movimentos(T, C).length, 1);
});

test("mesma referência com valor diferente é conflito, não novo crédito", () => {
  const ledger = comDeposito();
  assert.equal(codigo(() => ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 9900, referenciaPagamento: "PP261202.2005.M24586" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 3200);
});

test("reserva bloqueia saldo e recusa quando não chega", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });

  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 100, reservadoCentavos: 3100 });
  assert.equal(codigo(() => ledger.reservar({ tenantId: T, customerId: C, operationId: "OP2", valorCentavos: 200 })), "SALDO_INSUFICIENTE");
});

test("reserva repetida para a mesma operação não reserva duas vezes", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 1000 });
  const outra = ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 1000 });

  assert.equal(outra.repetido, true);
  assert.equal(ledger.saldo(T, C).reservadoCentavos, 1000);
});

test("captura consome a reserva uma única vez", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });
  ledger.capturar({ tenantId: T, operationId: "OP1" });
  const repetida = ledger.capturar({ tenantId: T, operationId: "OP1" });

  assert.equal(repetida.repetido, true);
  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 100, reservadoCentavos: 0 });
});

test("libertação devolve o saldo e impede captura posterior", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });
  ledger.libertar({ tenantId: T, operationId: "OP1" });

  assert.deepEqual(ledger.saldo(T, C), { disponivelCentavos: 3200, reservadoCentavos: 0 });
  assert.equal(codigo(() => ledger.capturar({ tenantId: T, operationId: "OP1" })), "RESERVA_JA_FECHADA");
});

test("captura impede libertação posterior (transferência feita não devolve saldo)", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });
  ledger.capturar({ tenantId: T, operationId: "OP1" });

  assert.equal(codigo(() => ledger.libertar({ tenantId: T, operationId: "OP1" })), "RESERVA_JA_FECHADA");
});

test("resultado incerto mantém a reserva: saldo continua bloqueado", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });

  assert.equal(ledger.saldo(T, C).reservadoCentavos, 3100);
});

test("outro Tenant não captura nem liberta reservas alheias", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });

  assert.equal(codigo(() => ledger.capturar({ tenantId: "T-B", operationId: "OP1" })), "RESERVA_INEXISTENTE");
  assert.equal(codigo(() => ledger.libertar({ tenantId: "T-B", operationId: "OP1" })), "RESERVA_INEXISTENTE");
  assert.deepEqual(ledger.saldo("T-B", C), { disponivelCentavos: 0, reservadoCentavos: 0 });
});

test("estorno de captura devolve o valor uma única vez e exige autor e motivo", () => {
  const ledger = comDeposito(3200);
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });
  const captura = ledger.capturar({ tenantId: T, operationId: "OP1" }).entry;

  assert.equal(codigo(() => ledger.estornar({ tenantId: T, entryId: captura.id, por: "", motivo: "x" })), "DADOS_INVALIDOS");
  assert.equal(codigo(() => ledger.estornar({ tenantId: T, entryId: captura.id, por: "admin", motivo: "" })), "DADOS_INVALIDOS");

  ledger.estornar({ tenantId: T, entryId: captura.id, por: "admin", motivo: "cliente não recebeu, comprovado" });
  const segunda = ledger.estornar({ tenantId: T, entryId: captura.id, por: "admin", motivo: "repetido" });

  assert.equal(segunda.repetido, true);
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 3200);
});

test("estorno de depósito já gasto é bloqueado", () => {
  const ledger = comDeposito(3200);
  const deposito = ledger.movimentos(T, C)[0];
  ledger.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });

  assert.equal(codigo(() => ledger.estornar({ tenantId: T, entryId: deposito.id, por: "admin", motivo: "erro" })), "SALDO_INSUFICIENTE");
});

test("estorno não atinge movimentos de outro Tenant", () => {
  const ledger = comDeposito(3200);
  const deposito = ledger.movimentos(T, C)[0];

  assert.equal(codigo(() => ledger.estornar({ tenantId: "T-B", entryId: deposito.id, por: "admin", motivo: "x" })), "MOVIMENTO_NAO_ESTORNAVEL");
});

test("ajuste exige autor, motivo e não deixa o saldo negativo", () => {
  const ledger = comDeposito(500);

  assert.equal(codigo(() => ledger.ajustar({ tenantId: T, customerId: C, valorCentavos: 100, por: "", motivo: "x", idempotencyKey: "a1" })), "DADOS_INVALIDOS");
  assert.equal(codigo(() => ledger.ajustar({ tenantId: T, customerId: C, valorCentavos: -600, por: "admin", motivo: "x", idempotencyKey: "a2" })), "SALDO_INSUFICIENTE");

  ledger.ajustar({ tenantId: T, customerId: C, valorCentavos: 250, por: "admin", motivo: "bónus", idempotencyKey: "a3" });
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 750);
});

test("valores inválidos são recusados", () => {
  const ledger = createLedger();

  for (const valor of [0, -1, 1.5, NaN, "100"]) {
    assert.equal(codigo(() => ledger.depositar({ tenantId: T, customerId: C, valorCentavos: valor, referenciaPagamento: "R" })), "VALOR_INVALIDO");
  }
});

test("persiste e recupera os mesmos saldos e reservas após reinício", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const file = path.join(dir, "ledger.json");

  const a = createLedger({ file });
  a.depositar({ tenantId: T, customerId: C, valorCentavos: 3200, referenciaPagamento: "R1" });
  a.reservar({ tenantId: T, customerId: C, operationId: "OP1", valorCentavos: 3100 });

  const b = createLedger({ file });
  assert.deepEqual(b.saldo(T, C), { disponivelCentavos: 100, reservadoCentavos: 0 + 3100 });
  assert.equal(b.capturar({ tenantId: T, operationId: "OP1" }).repetido, false);
  assert.equal(createLedger({ file }).saldo(T, C).reservadoCentavos, 0);
});

test("ficheiro ilegível não arranca vazio", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const file = path.join(dir, "ledger.json");
  fs.writeFileSync(file, "{ não é json");

  assert.throws(() => createLedger({ file }), (err) => err instanceof LedgerError && err.code === "LEDGER_ILEGIVEL");
});

test("falha ao gravar desfaz o movimento em memória", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const bloqueio = path.join(dir, "ficheiro");
  fs.writeFileSync(bloqueio, "x");

  const ledger = createLedger({ file: path.join(bloqueio, "ledger.json") });

  assert.equal(codigo(() => ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 3200, referenciaPagamento: "R1" })), "PERSISTENCIA_FALHOU");
  assert.equal(ledger.saldo(T, C).disponivelCentavos, 0);
  assert.equal(ledger.movimentos(T, C).length, 0);
});


test("duas instâncias independentes recarregam o ledger antes de reservar", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-handles-"));
  const file = path.join(dir, "ledger.json");
  const a = createLedger({ file });
  const b = createLedger({ file });
  a.depositar({ tenantId: T, customerId: C, valorCentavos: 2000, referenciaPagamento: "HANDLE-A" });
  b.depositar({ tenantId: T, customerId: C, valorCentavos: 1500, referenciaPagamento: "HANDLE-B" });
  assert.deepEqual(a.saldo(T, C), { disponivelCentavos: 3500, reservadoCentavos: 0 });
  a.reservar({ tenantId: T, customerId: C, operationId: "H-OP-1", valorCentavos: 3000 });
  assert.equal(codigo(() => b.reservar({ tenantId: T, customerId: C, operationId: "H-OP-2", valorCentavos: 600 })), "SALDO_INSUFICIENTE");
  assert.deepEqual(b.saldo(T, C), { disponivelCentavos: 500, reservadoCentavos: 3000 });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dois processos concorrentes não perdem depósitos nem referências", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-processes-"));
  const file = path.join(dir, "ledger.json");
  const modulePath = path.resolve(__dirname, "../src/automation/services/ledgerService.js");
  const childCode = [
    'const { createLedger } = require(' + JSON.stringify(modulePath) + ');',
    'const ledger = createLedger({ file: ' + JSON.stringify(file) + ', lockTimeoutMs: 10000 });',
    'for (let i = 0; i < 12; i += 1) ledger.depositar({ tenantId: "T", customerId: "C", valorCentavos: 100, referenciaPagamento: process.argv[1] + "-" + i });'
  ].join("\\n");
  const start = (name) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", childCode, name], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error("child " + name + " exited " + code + ": " + stderr)));
  });
  await Promise.all([start("PROC-A"), start("PROC-B")]);
  const ledger = createLedger({ file });
  assert.equal(ledger.saldo("T", "C").disponivelCentavos, 2400);
  assert.equal(ledger.movimentos("T", "C").length, 24);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("bloqueio obsoleto falha fechado sem sobrescrever o ledger", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-stale-lock-"));
  const file = path.join(dir, "ledger.json");
  fs.writeFileSync(file + ".lock", JSON.stringify({ pid: 2147483647, hostname: os.hostname(), token: "stale" }));
  const ledger = createLedger({ file, lockTimeoutMs: 100 });
  assert.equal(codigo(() => ledger.depositar({ tenantId: T, customerId: C, valorCentavos: 100, referenciaPagamento: "STALE" })), "LEDGER_LOCK_STALE");
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(file + ".lock"), true);
  fs.rmSync(dir, { recursive: true, force: true });
});
