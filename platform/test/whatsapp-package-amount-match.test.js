"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-package-match-"));
process.env.AUTOMATION_DB_FILE = path.join(temp, "automation.json");
process.env.AUTOMATION_BACKUP_INTERVAL_MIN = "99999";

const tenants = require("../src/automation/services/tenantService");
const identity = require("../src/automation/services/customerIdentityService");
const storefront = require("../src/automation/services/storefrontService");
const whatsappPackageMatcher = require("../src/automation/services/whatsappPackageAmountMatchService");

let sequence = 0;

function criarTenant() {
    sequence += 1;
    const tenant = tenants.criarTenant({
        nome: "Package Match " + sequence
    });
    assert.ok(tenant.id);

    const license = tenants.gerarCodigoLicenca(30);
    assert.ok(license.codigo);
    assert.equal(tenants.ativarLicenca(tenant.id, license.codigo).ok, true);

    const groupId = "123456789-223456789" + String(sequence).padStart(1, "0") + "@g.us";
    const pairing = identity.criarCodigoAssociacaoGrupo(tenant.id);
    assert.ok(pairing.codigo);
    assert.equal(
        identity.associarGrupoPorCodigo(groupId, "Grupo Package Match", pairing.codigo).ok,
        true
    );

    const configured = storefront.configurarLoja(tenant.id, {
        slug: "package-match-" + sequence,
        nome: "Loja Package Match " + sequence,
        publicado: true,
        metodosPagamento: []
    });
    assert.equal(configured.ok, true);

    return { tenant, groupId };
}

function criarProduto(tenantId, {
    nome,
    precoMT,
    quantidadeMB,
    ativo = true
}) {
    const result = storefront.criarProduto(tenantId, {
        nome,
        precoMT,
        quantidadeMB,
        categoria: "MENSAL",
        ativo
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.produto;
}

test.after(() => {
    fs.rmSync(temp, { recursive: true, force: true });
});

test("identifica pacote único por preço exacto em centavos sem debitar", () => {
    const fixture = criarTenant();
    const product = criarProduto(fixture.tenant.id, {
        nome: "10 GB",
        precoMT: 350,
        quantidadeMB: 10240
    });

    const result = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: fixture.groupId,
        valorMT: "350,00"
    });

    assert.equal(result.ok, true);
    assert.equal(result.estado, "CORRESPONDENCIA_UNICA");
    assert.equal(result.valorCentavos, 35000);
    assert.equal(result.correspondencias.length, 1);
    assert.equal(result.correspondencias[0].id, product.id);
    assert.equal(result.correspondencias[0].quantidadeMB, 10240);
    assert.equal(result.exigeConfirmacaoCliente, true);
    assert.equal(result.semDebito, true);
});

test("não escolhe automaticamente quando dois pacotes têm o mesmo preço", () => {
    const fixture = criarTenant();
    criarProduto(fixture.tenant.id, {
        nome: "5 GB",
        precoMT: 175,
        quantidadeMB: 5120
    });
    criarProduto(fixture.tenant.id, {
        nome: "Pacote especial 6 GB",
        precoMT: 175,
        quantidadeMB: 6144
    });

    const result = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: fixture.groupId,
        valorMT: 175
    });

    assert.equal(result.estado, "MULTIPLAS_CORRESPONDENCIAS");
    assert.equal(result.correspondencias.length, 2);
    assert.equal(result.exigeEscolhaCliente, true);
    assert.equal(result.semDebito, true);
});

test("sem correspondência exacta apresenta alternativas e informa diferença sem usar o dinheiro", () => {
    const fixture = criarTenant();
    criarProduto(fixture.tenant.id, {
        nome: "1 GB",
        precoMT: 35,
        quantidadeMB: 1024
    });
    criarProduto(fixture.tenant.id, {
        nome: "5 GB",
        precoMT: 175,
        quantidadeMB: 5120
    });
    criarProduto(fixture.tenant.id, {
        nome: "10 GB",
        precoMT: 350,
        quantidadeMB: 10240
    });
    criarProduto(fixture.tenant.id, {
        nome: "Pacote inactivo",
        precoMT: 99,
        quantidadeMB: 2048,
        ativo: false
    });

    const result = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: fixture.groupId,
        valorMT: 100,
        limiteAlternativas: 2
    });

    assert.equal(result.estado, "SEM_CORRESPONDENCIA");
    assert.equal(result.correspondencias.length, 0);
    assert.equal(result.alternativas.length, 2);
    assert.equal(result.alternativas[0].nome, "1 GB");
    assert.equal(result.alternativas[0].tipoDiferenca, "SOBRA");
    assert.equal(result.alternativas[0].diferencaCentavos, 6500);
    assert.equal(result.alternativas[1].nome, "5 GB");
    assert.equal(result.alternativas[1].tipoDiferenca, "FALTA");
    assert.equal(result.semDebito, true);
    assert.equal(result.exigeEscolhaCliente, true);
});

test("o catálogo é isolado por Tenant e ignora grupos não associados", () => {
    const first = criarTenant();
    const second = criarTenant();
    const ownProduct = criarProduto(first.tenant.id, {
        nome: "Pacote 250 MT",
        precoMT: 250,
        quantidadeMB: 7168
    });
    criarProduto(second.tenant.id, {
        nome: "Pacote externo",
        precoMT: 250,
        quantidadeMB: 8192
    });

    const result = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: first.groupId,
        valorMT: 250
    });

    assert.equal(result.estado, "CORRESPONDENCIA_UNICA");
    assert.equal(result.correspondencias.length, 1);
    assert.equal(result.correspondencias[0].id, ownProduct.id);

    const unknownGroup = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: "123456789-999999999@g.us",
        valorMT: 250
    });
    assert.equal(unknownGroup.ok, false);
    assert.equal(unknownGroup.code, "GROUP_NOT_LINKED");
});

test("recusa valores inválidos e não interpreta preço aproximado como correspondência", () => {
    const fixture = criarTenant();
    criarProduto(fixture.tenant.id, {
        nome: "Pacote 350 MT",
        precoMT: 350,
        quantidadeMB: 10240
    });

    const invalid = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: fixture.groupId,
        valorMT: 0
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, "PAYMENT_AMOUNT_INVALID");

    const near = whatsappPackageMatcher.identificarPacotesPorValor({
        groupId: fixture.groupId,
        valorMT: 349.99
    });
    assert.equal(near.estado, "SEM_CORRESPONDENCIA");
    assert.equal(near.correspondencias.length, 0);
    assert.equal(near.alternativas[0].tipoDiferenca, "FALTA");
    assert.equal(near.alternativas[0].diferencaCentavos, 1);
});
