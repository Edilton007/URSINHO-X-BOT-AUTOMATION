"use strict";

// ============================================================
// LEDGER FINANCEIRO (carteira interna do cliente, por Tenant)
//
// Regras:
//  - Livro só de acréscimos: nada é apagado nem editado. Um erro corrige-se
//    com um movimento inverso (ESTORNO) ou um AJUSTE com autor e motivo.
//  - Valores em centavos (inteiros). Nunca ponto flutuante.
//  - Todo movimento tem chave de idempotência. Repetir o mesmo pedido devolve
//    o movimento original e nunca credita nem debita duas vezes.
//  - Compra em duas fases: RESERVA (bloqueia o saldo) e depois CAPTURA
//    (transferência confirmada) ou LIBERTACAO (falha comprovada sem
//    transferência). Resultado incerto mantém a reserva (PENDENTE_REVISAO).
//  - Tudo é limitado ao tenantId recebido. Um Tenant nunca vê nem altera
//    reservas e movimentos de outro.
//  - Se a gravação falhar, o movimento é desfeito em memória.
//
// Este módulo é independente do automationDb.js: usa o seu próprio ficheiro
// (AUTOMATION_LEDGER_FILE) com gravação atómica.
// ============================================================

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const TIPOS = Object.freeze({
  DEPOSITO: "DEPOSITO",
  RESERVA: "RESERVA",
  CAPTURA: "CAPTURA",
  LIBERTACAO: "LIBERTACAO",
  ESTORNO: "ESTORNO",
  AJUSTE: "AJUSTE"
});

class LedgerError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "LedgerError";
    this.code = code;
  }
}

function texto(valor, nome) {
  if (typeof valor !== "string" || !valor.trim()) {
    throw new LedgerError("DADOS_INVALIDOS", `${nome} é obrigatório.`);
  }
  return valor.trim();
}

function centavosPositivos(valor) {
  if (!Number.isSafeInteger(valor) || valor <= 0) {
    throw new LedgerError("VALOR_INVALIDO", "valorCentavos tem de ser um inteiro positivo.");
  }
  return valor;
}

function mtParaCentavos(mt) {
  const n = Number(mt);
  if (!Number.isFinite(n)) throw new LedgerError("VALOR_INVALIDO", "Valor em MT inválido.");
  return Math.round(n * 100);
}

// [delta no disponível, delta no reservado]
function efeito(e) {
  const v = e.valorCentavos;
  switch (e.tipo) {
    case TIPOS.DEPOSITO: return [v, 0];
    case TIPOS.RESERVA: return [-v, v];
    case TIPOS.CAPTURA: return [0, -v];
    case TIPOS.LIBERTACAO: return [v, -v];
    case TIPOS.ESTORNO: return [e.efeito === "CREDITO" ? v : -v, 0];
    case TIPOS.AJUSTE: return [v, 0];
    default: return [0, 0];
  }
}

function createLedger({ file = null, now = Date.now, lockTimeoutMs = 5000, lockRetryMs = 10 } = {}) {
  const entries = [];
  const idem = new Map();
  const reservas = new Map();
  const lockFile = file ? `${file}.lock` : null;
  const hostname = os.hostname();
  const waitCell = new Int32Array(new SharedArrayBuffer(4));

  function indexar(entry) {
    idem.set(`${entry.tenantId}|${entry.idempotencyKey}`, entry);

    const chave = `${entry.tenantId}|${entry.operationId}`;

    if (entry.tipo === TIPOS.RESERVA) {
      reservas.set(chave, { entryId: entry.id, customerId: entry.customerId, valorCentavos: entry.valorCentavos, estado: "ATIVA" });
    } else if (entry.tipo === TIPOS.CAPTURA && reservas.has(chave)) {
      reservas.get(chave).estado = "CAPTURADA";
    } else if (entry.tipo === TIPOS.LIBERTACAO && reservas.has(chave)) {
      reservas.get(chave).estado = "LIBERTADA";
    }
  }

  function carregar() {
    if (!file) return;
    if (!fs.existsSync(file)) {
      if (entries.length > 0) throw new LedgerError("LEDGER_AUSENTE", "O ficheiro do ledger desapareceu depois de existirem movimentos em memória. Serviço bloqueado.");
      return;
    }
    let dados;
    try {
      dados = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!dados || !Array.isArray(dados.entries)) throw new Error("estrutura inválida");
    } catch (err) {
      throw new LedgerError("LEDGER_ILEGIVEL", `O ledger está ilegível (${err.message}). Não arranca vazio para não perder o histórico financeiro.`);
    }
    entries.length = 0;
    idem.clear();
    reservas.clear();
    for (const entry of dados.entries) {
      entries.push(Object.freeze(entry));
      indexar(entry);
    }
  }

  function adquirirBloqueio() {
    if (!lockFile) return null;
    try { fs.mkdirSync(path.dirname(lockFile), { recursive: true }); }
    catch (err) { throw new LedgerError("PERSISTENCIA_FALHOU", `Movimento não gravado: ${err.message}`); }
    const limite = Date.now() + Math.max(100, Number(lockTimeoutMs) || 5000);
    while (Date.now() <= limite) {
      let fd;
      try {
        fd = fs.openSync(lockFile, "wx", 0o600);
        const owner = { pid: process.pid, hostname, token: crypto.randomUUID(), criadoEmMs: now() };
        fs.writeFileSync(fd, JSON.stringify(owner), "utf8");
        fs.fsyncSync(fd);
        return { fd, token: owner.token };
      } catch (err) {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
        if (err?.code !== "EEXIST") throw new LedgerError("LEDGER_LOCK_FAILED", `Não foi possível bloquear o ledger: ${err.message}`);
        let owner;
        try {
          const raw = fs.readFileSync(lockFile, "utf8");
          if (!raw.trim()) { Atomics.wait(waitCell, 0, 0, Math.min(lockRetryMs, 20)); continue; }
          owner = JSON.parse(raw);
        } catch (readError) {
          if (readError?.code === "ENOENT") continue;
          throw new LedgerError("LEDGER_LOCK_UNSAFE", "O bloqueio do ledger não contém um proprietário válido. Não foi removido automaticamente.");
        }
        if (owner.hostname === hostname && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); }
          catch (probeError) {
            if (probeError?.code === "ESRCH") throw new LedgerError("LEDGER_LOCK_STALE", `O bloqueio ${lockFile} pertence ao PID ${owner.pid}, que já não está activo. Confirme que não existe outro Backend antes de remover o ficheiro.`);
            if (probeError?.code !== "EPERM") throw probeError;
          }
        }
        if (Date.now() >= limite) throw new LedgerError("LEDGER_LOCK_TIMEOUT", `O ledger continua bloqueado por outro processo (${owner.hostname || "host desconhecido"}, PID ${owner.pid || "desconhecido"}).`);
        Atomics.wait(waitCell, 0, 0, Math.max(1, Math.min(Number(lockRetryMs) || 10, 50)));
      }
    }
    throw new LedgerError("LEDGER_LOCK_TIMEOUT", "Tempo esgotado à espera do bloqueio exclusivo do ledger.");
  }

  function libertarBloqueio(lock) {
    if (!lockFile || !lock) return;
    try {
      const owner = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (owner.token === lock.token && owner.pid === process.pid && owner.hostname === hostname) fs.unlinkSync(lockFile);
    } catch (err) {
      if (err?.code !== "ENOENT") throw new LedgerError("LEDGER_LOCK_RELEASE_FAILED", `Não foi possível libertar o bloqueio do ledger: ${err.message}`);
    } finally { try { fs.closeSync(lock.fd); } catch {} }
  }

  function transacionar(fn) {
    if (!file) return fn();
    const lock = adquirirBloqueio();
    try { carregar(); return fn(); }
    finally { libertarBloqueio(lock); }
  }

  function persistir() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let fd;
    try {
      fd = fs.openSync(tmp, "wx", 0o600);
      fs.writeFileSync(fd, JSON.stringify({ versao: 1, entries }), "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmp, file);
      try {
        const dirFd = fs.openSync(path.dirname(file), "r");
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
      } catch {}
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    }
  }

  function saldo(tenantId, customerId) {
    carregar();
    const t = texto(tenantId, "tenantId");
    const c = texto(customerId, "customerId");
    let disponivel = 0;
    let reservado = 0;

    for (const e of entries) {
      if (e.tenantId !== t || e.customerId !== c) continue;
      const [d, r] = efeito(e);
      disponivel += d;
      reservado += r;
    }

    return { disponivelCentavos: disponivel, reservadoCentavos: reservado };
  }

  function repetido(tenantId, chave, esperado) {
    const existente = idem.get(`${tenantId}|${chave}`);

    if (!existente) return null;

    for (const [k, v] of Object.entries(esperado)) {
      if (existente[k] !== v) {
        throw new LedgerError("IDEMPOTENCY_CONFLICT", `A chave ${chave} já foi usada com dados diferentes (${k}).`);
      }
    }

    return existente;
  }

  function registar(dados) {
    const emMs = now();
    const entry = Object.freeze({
      id: crypto.randomUUID(),
      ref: `LED-${new Date(emMs).getUTCFullYear()}-${String(entries.length + 1).padStart(6, "0")}`,
      ...dados,
      emMs
    });

    entries.push(entry);

    try {
      persistir();
    } catch (err) {
      entries.pop();
      throw new LedgerError("PERSISTENCIA_FALHOU", `Movimento não gravado: ${err.message}`);
    }

    indexar(entry);
    return entry;
  }

  function resposta(entry, foiRepetido) {
    return { entry, repetido: foiRepetido, saldo: saldo(entry.tenantId, entry.customerId) };
  }

  function depositar({ tenantId, customerId, valorCentavos, referenciaPagamento }) {
    return transacionar(() => {
    const t = texto(tenantId, "tenantId");
    const c = texto(customerId, "customerId");
    const ref = texto(referenciaPagamento, "referenciaPagamento");
    const v = centavosPositivos(valorCentavos);
    const chave = `deposito:${ref}`;

    const ja = repetido(t, chave, { customerId: c, valorCentavos: v, tipo: TIPOS.DEPOSITO });
    if (ja) return resposta(ja, true);

    return resposta(registar({ tenantId: t, customerId: c, tipo: TIPOS.DEPOSITO, valorCentavos: v, referenciaPagamento: ref, idempotencyKey: chave, operationId: null }), false);
    });
  }

  function reservar({ tenantId, customerId, operationId, valorCentavos }) {
    return transacionar(() => {
    const t = texto(tenantId, "tenantId");
    const c = texto(customerId, "customerId");
    const op = texto(operationId, "operationId");
    const v = centavosPositivos(valorCentavos);
    const chave = `reserva:${op}`;

    const ja = repetido(t, chave, { customerId: c, valorCentavos: v, tipo: TIPOS.RESERVA });
    if (ja) return resposta(ja, true);

    if (saldo(t, c).disponivelCentavos < v) {
      throw new LedgerError("SALDO_INSUFICIENTE", "Saldo disponível insuficiente para reservar.");
    }

    return resposta(registar({ tenantId: t, customerId: c, tipo: TIPOS.RESERVA, valorCentavos: v, operationId: op, idempotencyKey: chave }), false);
    });
  }

  function fecharReserva(tipo, { tenantId, operationId }) {
    return transacionar(() => {
    const t = texto(tenantId, "tenantId");
    const op = texto(operationId, "operationId");
    const reserva = reservas.get(`${t}|${op}`);

    if (!reserva) throw new LedgerError("RESERVA_INEXISTENTE", "Não existe reserva para esta operação neste Tenant.");

    const chave = `${tipo === TIPOS.CAPTURA ? "captura" : "libertacao"}:${op}`;
    const ja = idem.get(`${t}|${chave}`);

    if (ja) return resposta(ja, true);

    if (reserva.estado !== "ATIVA") {
      throw new LedgerError("RESERVA_JA_FECHADA", `A reserva já está ${reserva.estado}.`);
    }

    return resposta(registar({ tenantId: t, customerId: reserva.customerId, tipo, valorCentavos: reserva.valorCentavos, operationId: op, idempotencyKey: chave }), false);
    });
  }

  const capturar = (dados) => fecharReserva(TIPOS.CAPTURA, dados);
  const libertar = (dados) => fecharReserva(TIPOS.LIBERTACAO, dados);

  function estornar({ tenantId, entryId, por, motivo }) {
    return transacionar(() => {
    const t = texto(tenantId, "tenantId");
    const autor = texto(por, "por");
    const razao = texto(motivo, "motivo");
    const original = entries.find((e) => e.id === entryId && e.tenantId === t);

    if (!original || (original.tipo !== TIPOS.DEPOSITO && original.tipo !== TIPOS.CAPTURA)) {
      throw new LedgerError("MOVIMENTO_NAO_ESTORNAVEL", "Só depósitos e capturas do próprio Tenant podem ser estornados.");
    }

    const chave = `estorno:${original.id}`;
    const ja = idem.get(`${t}|${chave}`);

    if (ja) return resposta(ja, true);

    const efeitoEstorno = original.tipo === TIPOS.DEPOSITO ? "DEBITO" : "CREDITO";

    if (efeitoEstorno === "DEBITO" && saldo(t, original.customerId).disponivelCentavos < original.valorCentavos) {
      throw new LedgerError("SALDO_INSUFICIENTE", "O cliente já gastou este depósito. Estorno bloqueado, abrir revisão.");
    }

    return resposta(registar({
      tenantId: t,
      customerId: original.customerId,
      tipo: TIPOS.ESTORNO,
      valorCentavos: original.valorCentavos,
      efeito: efeitoEstorno,
      originalId: original.id,
      operationId: original.operationId || null,
      idempotencyKey: chave,
      por: autor,
      motivo: razao
    }), false);
    });
  }

  function ajustar({ tenantId, customerId, valorCentavos, por, motivo, idempotencyKey }) {
    return transacionar(() => {
    const t = texto(tenantId, "tenantId");
    const c = texto(customerId, "customerId");
    const autor = texto(por, "por");
    const razao = texto(motivo, "motivo");
    const chave = `ajuste:${texto(idempotencyKey, "idempotencyKey")}`;

    if (!Number.isSafeInteger(valorCentavos) || valorCentavos === 0) {
      throw new LedgerError("VALOR_INVALIDO", "valorCentavos tem de ser um inteiro diferente de zero.");
    }

    const ja = repetido(t, chave, { customerId: c, valorCentavos, tipo: TIPOS.AJUSTE });
    if (ja) return resposta(ja, true);

    if (valorCentavos < 0 && saldo(t, c).disponivelCentavos + valorCentavos < 0) {
      throw new LedgerError("SALDO_INSUFICIENTE", "O ajuste deixaria o saldo negativo.");
    }

    return resposta(registar({ tenantId: t, customerId: c, tipo: TIPOS.AJUSTE, valorCentavos, idempotencyKey: chave, operationId: null, por: autor, motivo: razao }), false);
    });
  }

  function obterReserva({ tenantId, operationId }) {
    carregar();
    const t = texto(tenantId, "tenantId");
    const op = texto(operationId, "operationId");
    const reserva = reservas.get(`${t}|${op}`);
    return reserva ? Object.freeze({ tenantId: t, operationId: op, ...reserva }) : null;
  }

  function listarReservas() {
    carregar();
    return [...reservas.entries()].map(([chave, reserva]) => {
      const separador = chave.indexOf("|");
      return Object.freeze({ tenantId: chave.slice(0, separador), operationId: chave.slice(separador + 1), ...reserva });
    });
  }

  function movimentos(tenantId, customerId) {
    carregar();
    const t = texto(tenantId, "tenantId");
    const c = texto(customerId, "customerId");
    return entries.filter((e) => e.tenantId === t && e.customerId === c);
  }

  carregar();

  return { depositar, reservar, capturar, libertar, estornar, ajustar, saldo, movimentos, obterReserva, listarReservas };
}

module.exports = { createLedger, LedgerError, TIPOS, mtParaCentavos };
