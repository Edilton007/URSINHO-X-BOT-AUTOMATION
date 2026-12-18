"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("comando pacote cria e altera produtos no catálogo central, sem tabela paralela", () => {
    const source = fs.readFileSync(path.join(__dirname, "../src/commands/admin/pacote.js"), "utf8");
    assert.match(source, /storefrontService\.criarProduto/);
    assert.match(source, /storefrontService\.atualizarProduto/);
    assert.match(source, /permission:\s*"admin"/);
    assert.match(source, /listarProdutos/);
});
