"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-tenant-config-sync-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.SALES_DB_FILE = path.join(temp, "sales.json");

const tenantService = require("../src/automation/services/tenantService");
const identity = require("../src/automation/services/customerIdentityService");
const storefront = require("../src/automation/services/storefrontService");
const config = require("../src/automation/services/whatsappTenantConfigService");

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("pagamento alterado no WhatsApp é guardado no catálogo central do Tenant", () => {
    const tenant = tenantService.criarTenant({ nome: "Tenant sync test" });
    const licence = tenantService.gerarCodigoLicenca(30);
    assert.equal(tenantService.ativarLicenca(tenant.id, licence.codigo).ok, true);

    const groupId = "123456789-1234567890@g.us";
    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.ok(pairing.codigo);
    assert.equal(identity.associarGrupoPorCodigo(groupId, "Grupo sync", pairing.codigo).ok, true);

    const payment = config.setPagamentoGrupo(groupId, "mpesa", "841234567", "Titular Teste");
    assert.equal(payment.synced, true);
    const store = storefront.getStoreByTenant(tenant.id);
    assert.equal(store.metodosPagamento[0].tipo, "MPESA");
    assert.equal(store.metodosPagamento[0].conta, "841234567");
    assert.equal(store.metodosPagamento[0].ativo, true);
});

test("método removido no WhatsApp fica desactivado no Tenant, sem apagar auditoria/configuração", () => {
    const tenant = tenantService.criarTenant({ nome: "Tenant sync remove" });
    const licence = tenantService.gerarCodigoLicenca(30);
    tenantService.ativarLicenca(tenant.id, licence.codigo);
    const groupId = "123456789-1234567891@g.us";
    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    identity.associarGrupoPorCodigo(groupId, "Grupo sync remove", pairing.codigo);
    config.setPagamentoGrupo(groupId, "emola", "861234567", "Titular");
    assert.equal(config.removerPagamentoGrupo(groupId, "emola"), true);
    const store = storefront.getStoreByTenant(tenant.id);
    assert.equal(store.metodosPagamento[0].ativo, false);
});
