"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-group-license-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.AUTOMATION_ORDERS_FILE = path.join(temp, "orders.json");

const db = require("../src/automation/database/automationDb");
const tenantService = require("../src/automation/services/tenantService");
const identity = require("../src/automation/services/customerIdentityService");

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

let tenantSequence = 0;
function prepararTenant(limite = 3) {
    tenantSequence += 1;
    const tenant = tenantService.criarTenant({ nome: "Tenant grupos " + tenantSequence });
    const licenca = tenantService.gerarCodigoLicenca(30);
    licenca.limites = { gruposWhatsApp: limite };
    licenca.plano = "TESTE";
    db.save();
    const ativacao = tenantService.ativarLicenca(tenant.id, licenca.codigo);
    assert.equal(ativacao.ok, true);
    return { tenant, licenca };
}

function associar(tenantId, sequence) {
    const pairing = identity.criarCodigoAssociacaoGrupo(tenantId);
    assert.equal(pairing.ok, true, JSON.stringify(pairing));
    const groupId = `25884000000${sequence}-123456789${sequence}@g.us`;
    return identity.associarGrupoPorCodigo(groupId, "Grupo " + sequence, pairing.codigo);
}

test("limite de grupos é lido da licença e bloqueia a associação seguinte", () => {
    const { tenant } = prepararTenant(1);
    const first = associar(tenant.id, 1);
    assert.equal(first.ok, true, JSON.stringify(first));

    const secondPairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.equal(secondPairing.code, "GROUP_LIMIT_REACHED");
    assert.match(secondPairing.error, /limite de 1 grupos/);

    const permissions = identity.obterPermissoesGrupos(tenant.id);
    assert.equal(permissions.ativa, true);
    assert.equal(permissions.limite, 1);
    assert.equal(permissions.utilizados, 1);
});

test("licença pode conceder grupos ilimitados sem limite fixo no código", () => {
    const { tenant } = prepararTenant(null);
    for (let i = 1; i <= 6; i += 1) {
        const result = associar(tenant.id, i + 10);
        assert.equal(result.ok, true, JSON.stringify(result));
    }
    const permissions = identity.obterPermissoesGrupos(tenant.id);
    assert.equal(permissions.limite, null);
    assert.equal(permissions.utilizados, 6);
});

test("licença expirada bloqueia novas associações sem apagar grupos existentes", () => {
    const { tenant, licenca } = prepararTenant(5);
    const existing = associar(tenant.id, 30);
    assert.equal(existing.ok, true);
    licenca.expiraEmMs = Date.now() - 1000;
    db.save();

    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.equal(pairing.code, "LICENSE_EXPIRED");
    assert.equal(identity.listarGruposDoTenant(tenant.id).length, 1);
    assert.equal(tenantService.getLicenca(tenant.id).estado, "EXPIRADA");
});

test("licença antiga sem quota explícita mantém compatibilidade com três grupos", () => {
    const { tenant, licenca } = prepararTenant(3);
    delete licenca.limites;
    db.save();

    for (let i = 1; i <= 3; i += 1) {
        assert.equal(associar(tenant.id, i + 40).ok, true);
    }
    const blocked = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.equal(blocked.code, "GROUP_LIMIT_REACHED");
    assert.equal(identity.obterPermissoesGrupos(tenant.id).limite, 3);
});

test("Tenant sem licença não pode gerar código de associação", () => {
    const tenant = tenantService.criarTenant({ nome: "Tenant sem licença" });
    const result = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.equal(result.code, "LICENSE_REQUIRED");
    assert.equal(result.ok, undefined);
});

test("Tenant tem área dedicada de grupos WhatsApp e apresenta a quota da licença", () => {
    const panel = fs.readFileSync(path.join(__dirname, "..", "automation", "painel", "index.html"), "utf8");
    assert.match(panel, /<section id="pageWhatsApp" class="page">/);
    assert.match(panel, /data-page="WhatsApp"/);
    assert.match(panel, /WhatsApp:'pageWhatsApp'/);
    assert.match(panel, /const limit=Object\.prototype\.hasOwnProperty\.call\(limites,'gruposWhatsApp'\)\?limites\.gruposWhatsApp:3/);
    assert.match(panel, /const licenseActive=state\.license\?\.estado==='ATIVA'/);
    assert.match(panel, /pageWhatsApp/);
    const settingsStart = panel.indexOf('<section id="pageSettings"');
    const whatsappPageStart = panel.indexOf('<section id="pageWhatsApp"');
    const settings = panel.slice(settingsStart, whatsappPageStart);
    assert.doesNotMatch(settings, /whatsappGroupsList/);
});

test("monitorização do grupo guarda apenas timestamp e tipo do evento", () => {
    const { tenant } = prepararTenant(2);
    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    const groupId = "258840000099-12345678999@g.us";
    assert.equal(identity.associarGrupoPorCodigo(groupId, "Grupo Monitorizado", pairing.codigo).ok, true);

    assert.equal(identity.registarAtividadeGrupo(groupId, "IMAGEM"), true);
    const listed = identity.listarGruposDoTenant(tenant.id)[0];
    assert.equal(listed.ultimaAtividadeTipo, "IMAGEM");
    assert.ok(Number.isSafeInteger(listed.ultimaAtividadeEmMs));
    assert.equal(Object.hasOwn(listed, "atividadePersistidaEmMs"), false);
    assert.equal(Object.hasOwn(listed, "texto"), false);
    assert.equal(Object.hasOwn(listed, "conteudo"), false);
    assert.equal(identity.registarAtividadeGrupo("258840000098-12345678998@g.us", "TEXTO"), false);
});
