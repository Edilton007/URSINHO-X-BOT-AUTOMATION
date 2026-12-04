"use strict";

// ============================================================
// RESOLUÇÃO MANUAL DA FILA FINANCEIRA (Master)
//
// A fila vive em db.system.financialReviewQueue e é preenchida pela
// reconciliação do operationService. A listagem e a re-verificação estão em
// financialReviewService. Este serviço acrescenta o que faltava: o
// administrador decidir um caso que o sistema não pode decidir sozinho
// (resultado parcial, suboperação ausente, reserva sem operação).
//
// Regras:
//  - Só o administrador resolve. Motivo obrigatório (mínimo 10 caracteres).
//  - CAPTURAR: a transferência foi comprovada, o valor reservado fica consumido.
//  - LIBERTAR: falha comprovada, o valor reservado volta ao saldo do cliente.
//  - RECONHECER: a reserva já está fechada; só regista que o caso foi visto.
//  - Nunca decide com operações ainda abertas (PENDENTE, AGUARDANDO_EXECUCAO,
//    EXECUTANDO, PENDENTE_REVISAO): resolver primeiro essas operações.
//  - Nunca contradiz o estado final das operações (libertar com tudo
//    CONCLUIDA, capturar com tudo FALHOU ou sem operações).
//  - Cada resolução guarda a assinatura das operações vista no momento, para a
//    reconciliação não reabrir o mesmo caso, e para o reabrir se algo mudar.
// ============================================================

const { operacoesDoGrupo, assinaturaOperacoes } = require("./financialSignature");

const DECISOES = ["CAPTURAR", "LIBERTAR", "RECONHECER"];
const ESTADOS_ABERTOS = ["PENDENTE", "AGUARDANDO_EXECUCAO", "EXECUTANDO", "PENDENTE_REVISAO"];

function falha(status, code, error) {
  return { error, code, status };
}

function criarServico({ db, getLedger, agora = Date.now }) {
  function fila() {
    db.system ||= {};
    db.system.financialReviewQueue ||= {};
    return db.system.financialReviewQueue;
  }

  function detalhar(entrada) {
    const ledger = getLedger();
    const reserva = ledger.obterReserva({ tenantId: entrada.tenantId, operationId: entrada.financialOperationId });
    const operacoes = operacoesDoGrupo(entrada.tenantId, entrada.financialOperationId, db.operations).map((op) => ({
      id: op.id, estado: op.estado, megas: op.megas, seq: op.seq || null, destino: op.destino
    }));

    return {
      ...entrada,
      reserva: reserva
        ? { estado: reserva.estado, customerId: reserva.customerId, valorCentavos: reserva.valorCentavos }
        : null,
      operacoes
    };
  }

  function resolver({ tenantId, financialOperationId, decisao, motivo, por } = {}) {
    const t = String(tenantId || "").trim();
    const fid = String(financialOperationId || "").trim();
    const acao = String(decisao || "").trim().toUpperCase();
    const razao = String(motivo || "").trim();
    const autor = String(por || "").trim();

    if (!t || !fid) return falha(400, "DADOS_INVALIDOS", "tenantId e financialOperationId são obrigatórios.");
    if (!DECISOES.includes(acao)) return falha(400, "DECISAO_INVALIDA", "Decisão inválida. Use CAPTURAR, LIBERTAR ou RECONHECER.");
    if (razao.length < 10) return falha(400, "MOTIVO_OBRIGATORIO", "Registe o motivo da decisão (mínimo 10 caracteres).");
    if (!autor) return falha(400, "AUTOR_OBRIGATORIO", "O responsável pela decisão é obrigatório.");

    const entrada = fila()[`${t}|${fid}`];
    if (!entrada) return falha(404, "ENTRADA_INEXISTENTE", "Não existe esta entrada na fila financeira.");
    if (entrada.estado !== "PENDENTE_REVISAO") return falha(409, "JA_RESOLVIDA", "Esta entrada já foi resolvida.");

    const ledger = getLedger();
    const reserva = ledger.obterReserva({ tenantId: t, operationId: fid });
    const ops = operacoesDoGrupo(t, fid, db.operations);
    const estados = ops.map((op) => op.estado);
    let movimento = null;

    if (acao === "RECONHECER") {
      if (reserva && reserva.estado === "ATIVA") {
        return falha(409, "RESERVA_ATIVA", "A reserva ainda está activa. Use CAPTURAR ou LIBERTAR.");
      }
    } else {
      if (!reserva) return falha(409, "SEM_RESERVA", "Não existe reserva para esta operação financeira.");

      const fechadaNoMesmoSentido =
        (acao === "CAPTURAR" && reserva.estado === "CAPTURADA") ||
        (acao === "LIBERTAR" && reserva.estado === "LIBERTADA");

      if (reserva.estado !== "ATIVA" && !fechadaNoMesmoSentido) {
        return falha(409, "RESERVA_JA_FECHADA", `A reserva já está ${reserva.estado}. Use RECONHECER para registar o caso.`);
      }

      if (estados.some((e) => ESTADOS_ABERTOS.includes(e))) {
        return falha(409, "OPERACOES_AINDA_ABERTAS", "Há operações ainda abertas. Resolva primeiro essas operações.");
      }

      if (acao === "LIBERTAR" && ops.length && estados.every((e) => e === "CONCLUIDA")) {
        return falha(409, "CONTRADIZ_OPERACOES", "Todas as operações estão CONCLUIDA: não se pode libertar o valor.");
      }

      if (acao === "CAPTURAR" && (!ops.length || estados.every((e) => e === "FALHOU"))) {
        return falha(409, "CONTRADIZ_OPERACOES", "Não há operação concluída que justifique capturar o valor.");
      }

      if (!fechadaNoMesmoSentido) {
        try {
          const r = acao === "CAPTURAR"
            ? ledger.capturar({ tenantId: t, operationId: fid })
            : ledger.libertar({ tenantId: t, operationId: fid });
          movimento = { id: r.entry.id, ref: r.entry.ref, tipo: r.entry.tipo };
        } catch (err) {
          return falha(409, (err && err.code) || "LEDGER_ERRO", (err && err.message) || "O ledger recusou a operação.");
        }
      }
    }

    const emMs = agora();
    entrada.estado = "RESOLVIDA";
    entrada.atualizadaEmMs = emMs;
    entrada.resolucao = {
      decisao: acao,
      motivo: razao.slice(0, 500),
      por: autor,
      emMs,
      assinatura: assinaturaOperacoes(t, fid, db.operations),
      estadosOperacoes: estados,
      movimento
    };

    db.auditar?.({
      tenantId: t, acao: "FINANCIAL_REVIEW_RESOLVED", financialOperationId: fid,
      decisao: acao, por: autor, motivo: razao.slice(0, 300), movimento
    });
    db.save();

    return { ok: true, entrada: detalhar(entrada) };
  }

  return { resolver };
}

let padrao = null;

function servicoPadrao() {
  if (!padrao) {
    padrao = criarServico({
      db: require("../database/automationDb"),
      getLedger: () => require("./operationSettlementService").obterLedger()
    });
  }
  return padrao;
}

module.exports = {
  criarServico,
  resolver: (...a) => servicoPadrao().resolver(...a)
};
