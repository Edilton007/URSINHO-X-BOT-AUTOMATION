"use strict";

const customerIdentityService = require("./customerIdentityService");
const storefrontService = require("./storefrontService");
const salesService = require("../../services/salesService");

const TIPOS = {
    mpesa: "MPESA",
    emola: "EMOLA",
    bim: "BANCO"
};

function resolverTenant(groupId) {
    const association = customerIdentityService.resolverTenantGrupo(groupId);
    if (association?.ok) return { tenantId: association.tenantId };
    if (association?.code === "GROUP_NOT_LINKED") return null;
    return { error: association?.error || "Não foi possível validar a associação do grupo." };
}

function obterPagamentosGrupo(groupId) {
    const association = resolverTenant(groupId);
    if (association?.error) return { mpesa: {}, emola: {}, bim: {} };
    if (!association) return salesService.getPayments(groupId);

    const store = storefrontService.getStoreByTenant(association.tenantId);
    const methods = Array.isArray(store?.metodosPagamento) ? store.metodosPagamento : [];
    const result = { mpesa: {}, emola: {}, bim: {} };
    for (const [legacy, type] of Object.entries(TIPOS)) {
        const method = methods.find(item =>
            String(item?.tipo || "").toUpperCase() === type && item.ativo !== false
        );
        if (method) {
            result[legacy] = {
                number: String(method.conta || method.numero || ""),
                name: String(method.titular || "")
            };
        }
    }
    return result;
}

function setPagamentoGrupo(groupId, tipoInput, numero, nome = "") {
    const legacyType = String(tipoInput || "").trim().toLowerCase();
    const type = TIPOS[legacyType] || String(tipoInput || "").trim().toUpperCase();
    if (!Object.values(TIPOS).includes(type)) return false;

    const association = resolverTenant(groupId);
    if (association?.error) return false;
    if (!association) return salesService.setPayment(groupId, legacyType, numero, nome);

    const tenantId = association.tenantId;
    const store = storefrontService.getStoreByTenant(tenantId);
    const methods = Array.isArray(store?.metodosPagamento)
        ? store.metodosPagamento.map(item => ({ ...item }))
        : [];

    let index = methods.findIndex(item =>
        String(item?.tipo || "").toUpperCase() === type && item.ativo !== false
    );
    if (index < 0) {
        index = methods.findIndex(item =>
            String(item?.tipo || "").toUpperCase() === type
        );
    }

    const existing = index >= 0 ? methods[index] : null;
    const method = {
        ...(existing || {}),
        id: String(existing?.id || "WA-" + type),
        tipo: type,
        nome: String(existing?.nome || (type === "MPESA" ? "M-Pesa" : type === "EMOLA" ? "e-Mola" : "Banco")),
        conta: String(numero || "").trim(),
        numero: String(numero || "").trim(),
        titular: String(nome || "").trim(),
        ativo: true
    };
    if (index >= 0) methods[index] = method;
    else methods.push(method);

    const result = storefrontService.configurarLoja(tenantId, { metodosPagamento: methods });
    if (result.error) return false;
    return { number: method.conta, name: method.titular, synced: true, tenantId };
}

function removerPagamentoGrupo(groupId, tipoInput) {
    const legacyType = String(tipoInput || "").trim().toLowerCase();
    const type = TIPOS[legacyType] || String(tipoInput || "").trim().toUpperCase();
    if (!Object.values(TIPOS).includes(type)) return false;

    const association = resolverTenant(groupId);
    if (association?.error) return false;
    if (!association) return salesService.removePayment(groupId, legacyType);

    const tenantId = association.tenantId;
    const store = storefrontService.getStoreByTenant(tenantId);
    const methods = Array.isArray(store?.metodosPagamento)
        ? store.metodosPagamento.map(item => ({ ...item }))
        : [];
    let changed = false;
    for (const method of methods) {
        if (String(method?.tipo || "").toUpperCase() === type && method.ativo !== false) {
            method.ativo = false;
            changed = true;
        }
    }
    if (!changed) return false;

    const result = storefrontService.configurarLoja(tenantId, { metodosPagamento: methods });
    return !result.error;
}

module.exports = {
    obterPagamentosGrupo,
    setPagamentoGrupo,
    removerPagamentoGrupo,
    resolverTenant
};
