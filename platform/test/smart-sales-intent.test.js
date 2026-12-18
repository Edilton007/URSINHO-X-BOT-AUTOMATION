"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const parser = require("../src/services/smartSalesIntentService");

test("interpreta pedidos com português informal e número Vodacom", () => {
    for (const message of [
        "manda 5gb pa 851234567",
        "mete 500mb 841234567",
        "net pra esse numero 100mb 851234567",
        "kero 2 gigas 841234567"
    ]) {
        const result = parser.analisarMensagem(message);
        assert.equal(result.intent, "PEDIDO", message);
        assert.ok(result.destino);
        assert.ok(result.quantidadeMB > 0);
    }
});

test("distingue consulta de preço, catálogo e pergunta de pagamento", () => {
    assert.equal(parser.analisarMensagem("quanto e 2gb").intent, "PRECO");
    assert.equal(parser.analisarMensagem("tens megas?").intent, "CATALOGO");
    assert.equal(parser.analisarMensagem("posso transferir?").intent, "PAGAMENTO");
});

test("pedido incompleto não inventa destino e não depende do histórico", () => {
    const result = parser.analisarMensagem("quero mais 2 gigas");
    assert.equal(result.intent, "PEDIDO_INCOMPLETO");
    assert.equal(result.destino, null);
    assert.equal(result.quantidadeMB, 2048);
    assert.equal(parser.analisarMensagem("851234567").intent, "NUMERO_SEM_PACOTE");
});

test("não confunde números de referência com destino e não cria pedido sem quantidade", () => {
    assert.equal(parser.analisarMensagem("posso transferir 460 MT?").intent, "PAGAMENTO");
    assert.equal(parser.analisarMensagem("bom dia").intent, "NENHUMA");
});
