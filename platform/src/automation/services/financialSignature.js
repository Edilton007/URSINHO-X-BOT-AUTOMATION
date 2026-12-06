"use strict";

// Assinatura estável do estado das operações de um grupo financeiro.
// Usada para saber se uma revisão financeira já resolvida por um humano
// continua a descrever exactamente a mesma situação.

function financialIdDe(op) {
  return op.financialOperationId || op.pedidoId || op.id;
}

function operacoesDoGrupo(tenantId, financialOperationId, operations) {
  return Object.values(operations || {}).filter(
    (op) => op && op.tenantId === tenantId && financialIdDe(op) === financialOperationId
  );
}

function assinaturaOperacoes(tenantId, financialOperationId, operations) {
  return operacoesDoGrupo(tenantId, financialOperationId, operations)
    .map((op) => `${op.id}:${op.estado}`)
    .sort()
    .join("|");
}

module.exports = { financialIdDe, operacoesDoGrupo, assinaturaOperacoes };
