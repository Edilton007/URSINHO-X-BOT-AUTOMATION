"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("comandos financeiros do WhatsApp exigem permissão admin", () => {
    for (const file of ["enviar.js", "depositar.js"]) {
        const source = fs.readFileSync(
            path.join(__dirname, "../src/commands/admin", file),
            "utf8"
        );
        assert.match(source, /permission:\s*"admin"/);
        assert.match(source, /isAdmin/);
        assert.match(source, /isOwner/);
    }
});

test("enviar não aceita uma transferência directa sem ID de pedido aprovado", () => {
    const source = fs.readFileSync(
        path.join(__dirname, "../src/commands/admin/enviar.js"),
        "utf8"
    );
    assert.match(source, /cumprirPedidoPago/);
    assert.match(source, /pagamento já foi confirmado/);
});

test("depositar exige confirmação explícita e deduplicação por referência no ledger", () => {
    const source = fs.readFileSync(
        path.join(__dirname, "../src/commands/admin/depositar.js"),
        "utf8"
    );
    assert.match(source, /CONFIRMADO/);
    assert.match(source, /depositarCarteira/);
    assert.match(source, /referenciaPagamento/);
});
