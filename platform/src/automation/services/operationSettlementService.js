"use strict";

// ============================================================
// LIQUIDAÇÃO FINANCEIRA DAS OPERAÇÕES
//
// Liga o estado real da operação (decidido pelo Backend com evidências) ao
// ledger. O dinheiro reservado só muda quando a operação chega a um estado
// final comprovado:
//
//   CONCLUIDA          -> captura a reserva (transferência confirmada)
//   FALHOU             -> liberta a reserva (falha sem transferência)
//   PENDENTE_REVISAO   -> não mexe: o saldo continua reservado
//   restantes estados  -> não mexe
//
// É uma varredura idempotente: pode correr a cada minuto, depois de um
// reinício ou duas vezes seguidas sem efeito duplicado. Nunca lança erro para
// quem a chama e nunca altera a operação.
//
// Se o ledger e a operação discordarem (por exemplo operação CONCLUIDA mas a
// reserva já foi libertada), a varredura NÃO corrige sozinha: devolve uma
// inconsistência para abrir incidente e revisão administrativa.
// ============================================================

const path = require("node:path");
const { createLedger } = require("./ledgerService");

let instancia = null;

function caminhoDoLedger() {
  if (process.env.AUTOMATION_LEDGER_FILE) return path.resolve(process.env.AUTOMATION_LEDGER_FILE);

  const base = process.env.AUTOMATION_DB_FILE
    ? path.dirname(path.resolve(process.env.AUTOMATION_DB_FILE))
    : path.join(__dirname, "..", "database");

  return path.join(base, "ledger.json");
}

function obterLedger() {
  if (!instancia) instancia = createLedger({ file: caminhoDoLedger() });
  return instancia;
}

function acaoPara(op) {
  if (op.estado === "CONCLUIDA") return "capturar";
  if (op.estado === "FALHOU") return "libertar";
  return null;
}

function liquidarOperacao(ledger, op) {
  const acao = acaoPara(op);

  if (!acao) return { resultado: "SEM_ACCAO" };

  try {
    const r = ledger[acao]({ tenantId: op.tenantId, operationId: op.id });
    return { resultado: r.repetido ? "JA_LIQUIDADA" : (acao === "capturar" ? "CAPTURADA" : "LIBERTADA"), entry: r.entry };
  } catch (err) {
    if (err && err.code === "RESERVA_INEXISTENTE") return { resultado: "SEM_RESERVA" };

    if (err && err.code === "RESERVA_JA_FECHADA") {
      return {
        resultado: "INCONSISTENCIA_FINANCEIRA",
        detalhe: `Operação ${op.estado} mas a reserva já foi fechada no sentido contrário.`
      };
    }

    return { resultado: "ERRO", detalhe: err && err.message ? err.message : String(err) };
  }
}

/**
 * Percorre as operações e liquida as que já têm estado final.
 * `jaLiquidadas` (opcional) evita reprocessar operações já resolvidas.
 */
function liquidarOperacoes(operations, { ledger = obterLedger(), jaLiquidadas = new Set() } = {}) {
  const resumo = { capturadas: 0, libertadas: 0, inconsistencias: [], erros: [] };

  for (const op of Object.values(operations || {})) {
    if (!op || !op.id || !op.tenantId || jaLiquidadas.has(`${op.tenantId}|${op.id}`)) continue;

    const { resultado, detalhe } = liquidarOperacao(ledger, op);

    if (resultado === "CAPTURADA") resumo.capturadas += 1;
    else if (resultado === "LIBERTADA") resumo.libertadas += 1;
    else if (resultado === "INCONSISTENCIA_FINANCEIRA") resumo.inconsistencias.push({ tenantId: op.tenantId, operationId: op.id, estado: op.estado, detalhe });
    else if (resultado === "ERRO") resumo.erros.push({ tenantId: op.tenantId, operationId: op.id, detalhe });

    if (["CAPTURADA", "LIBERTADA", "JA_LIQUIDADA", "SEM_RESERVA"].includes(resultado) && acaoPara(op)) {
      jaLiquidadas.add(`${op.tenantId}|${op.id}`);
    }
  }

  return resumo;
}

module.exports = { liquidarOperacao, liquidarOperacoes, obterLedger };
