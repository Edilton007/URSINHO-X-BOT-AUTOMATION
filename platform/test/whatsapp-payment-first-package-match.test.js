"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-pending-package-match-"));
process.env.SALES_DB_FILE = path.join(temp, "sales.json");
const sales = require("../src/services/salesService");

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("guarda correspondência única do pacote junto do comprovativo", () => {
    const groupId = "123456789-1234567890@g.us";
    const sender = "258841234567@s.whatsapp.net";
    const packageMatch = {
        ok: true,
        estado: "CORRESPONDENCIA_UNICA",
        valorCentavos: 17500,
        correspondencias: [{
            id: "PROD-10GB",
            nome: "10 GB",
            quantidadeMB: 10240,
            precoCentavos: 17500,
            precoMT: 175
        }],
        alternativas: [],
        exigeConfirmacaoCliente: true,
        semDebito: true
    };

    const saved = sales.savePendingPayment(groupId, {
        reference: "TX-PACKAGE-175",
        sender,
        operator: "emola",
        amount: 175,
        packageMatch,
        status: "aguardando_numero"
    });

    assert.ok(saved);
    const pending = sales.getLatestPendingPayment(groupId, sender);
    assert.equal(pending.packageMatch.estado, "CORRESPONDENCIA_UNICA");
    assert.equal(pending.packageMatch.correspondencias[0].id, "PROD-10GB");
    assert.equal(pending.status, "aguardando_numero");
});

test("preserva sugestões e não transforma valor sem pacote em crédito ou transferência", () => {
    const groupId = "123456789-1234567891@g.us";
    const sender = "258841234568@s.whatsapp.net";
    const packageMatch = {
        ok: true,
        estado: "SEM_CORRESPONDENCIA",
        valorCentavos: 46000,
        correspondencias: [],
        alternativas: [{
            id: "PROD-10GB",
            nome: "10 GB",
            quantidadeMB: 10240,
            precoCentavos: 50000,
            precoMT: 500,
            diferencaCentavos: 4000,
            diferencaMT: 40,
            tipoDiferenca: "FALTA"
        }],
        exigeEscolhaCliente: true,
        semDebito: true
    };

    sales.savePendingPayment(groupId, {
        reference: "TX-NO-MATCH-460",
        sender,
        amount: 460,
        packageMatch,
        status: "aguardando_numero"
    });

    const updated = sales.setPendingRecipientNumber(groupId, sender, "841234567");
    assert.equal(updated.recipientNumber, "841234567");
    assert.equal(updated.packageMatch.estado, "SEM_CORRESPONDENCIA");
    assert.equal(updated.status, "numero_recebido");
    assert.equal(updated.walletCredited, undefined);
    assert.equal(updated.operationId, undefined);
});
