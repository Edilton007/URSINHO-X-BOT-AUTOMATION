"use strict";

const customerIdentityService = require("./customerIdentityService");
const packageAmountMatchService = require("./packageAmountMatchService");

/**
 * Resolve o Tenant apenas pela associação persistida e validada do grupo.
 * Não aceita tenantId fornecido pelo cliente ou pelo texto da mensagem.
 */
function identificarPacotesPorValor({
    groupId,
    valorMT,
    limiteAlternativas = 5
} = {}) {
    const group = String(groupId || "").trim().toLowerCase();
    if (!/^\d{5,25}-\d{5,25}@g\.us$/.test(group)) {
        return {
            ok: false,
            code: "GROUP_INVALID",
            error: "Grupo WhatsApp inválido."
        };
    }

    const association = customerIdentityService.resolverTenantGrupo(group);
    if (!association.ok) {
        return {
            ok: false,
            code: association.code || "GROUP_NOT_LINKED",
            error: association.error || "Este grupo não tem Tenant associado."
        };
    }

    return packageAmountMatchService.resolverPacotesPorValor({
        tenantId: association.tenantId,
        valorMT,
        limiteAlternativas
    });
}

module.exports = { identificarPacotesPorValor };
