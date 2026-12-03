"use strict";

// Porta financeira: identidade interna do cliente associada ao Tenant.
const db = require("../database/automationDb");
const { obterLedger } = require("./operationSettlementService");
const FONTE_CARTEIRA = "CARTEIRA_INTERNA";

function erro(code, message) { return { ok: false, error: message, code }; }

function reservarAntesDaAutorizacao({ tenantId, operationId, financiamento = null }) {
  if (financiamento == null) return { ok: true, metadata: {} };
  if (!financiamento || typeof financiamento !== "object" || Array.isArray(financiamento))
    return erro("FINANCIAMENTO_INVALIDO", "Os dados de financiamento são inválidos.");
  if (String(financiamento.tipo || "").trim().toUpperCase() !== FONTE_CARTEIRA)
    return erro("FONTE_FINANCIAMENTO_NAO_SUPORTADA", "A fonte de financiamento não é suportada.");

  const customerId = String(financiamento.customerId || "").trim();
  const valorCentavos = financiamento.valorCentavos;
  if (!tenantId || typeof tenantId !== "string" || !operationId || typeof operationId !== "string" ||
      !customerId || customerId.length > 160 || !Number.isSafeInteger(valorCentavos) || valorCentavos <= 0)
    return erro("DADOS_FINANCEIROS_INVALIDOS", "tenantId, operationId, customerId interno e valorCentavos positivo são obrigatórios.");

  const customer = db.customers?.[customerId];
  const relation = db.customerTenantRelations?.[`${customerId}::${tenantId}`];
  if (!customer || customer.id !== customerId || !relation ||
      relation.customerId !== customerId || relation.tenantId !== tenantId)
    return erro("CLIENTE_FORA_DO_TENANT", "O cliente não tem uma associação interna válida com este Tenant.");

  try {
    const ledger = obterLedger();
    const anterior = ledger.obterReserva({ tenantId, operationId });
    if (anterior && anterior.estado !== "ATIVA")
      return erro("RESERVA_JA_FECHADA", `A reserva já está ${anterior.estado}; a operação não pode ser autorizada novamente.`);
    const movimento = ledger.reservar({ tenantId, customerId, operationId, valorCentavos });
    const confirmada = ledger.obterReserva({ tenantId, operationId });
    if (!confirmada || confirmada.estado !== "ATIVA" || confirmada.customerId !== customerId ||
        confirmada.valorCentavos !== valorCentavos)
      return erro("RESERVA_NAO_CONFIRMADA", "O ledger não confirmou a reserva esperada. A operação não foi autorizada.");
    return { ok: true, metadata: {
      financialRequired: true, financialSource: FONTE_CARTEIRA, financialCustomerId: customerId,
      financialAmountCentavos: valorCentavos, financialOperationId: operationId,
      financialReservationEntryId: movimento.entry.id
    }};
  } catch (cause) {
    return erro(cause?.code || "RESERVA_FINANCEIRA_FALHOU",
      cause?.message || "Não foi possível reservar o saldo. A operação não foi autorizada.");
  }
}
module.exports = { reservarAntesDaAutorizacao, FONTE_CARTEIRA };
