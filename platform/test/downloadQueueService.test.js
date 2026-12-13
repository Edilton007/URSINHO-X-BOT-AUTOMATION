const test = require("node:test");
const assert = require("node:assert/strict");

function carregarFila(variaveis = {}) {
    const nomes = ["DOWNLOAD_CONCURRENCY", "DOWNLOAD_QUEUE_MAX_WAITING"];
    const anteriores = Object.fromEntries(nomes.map((nome) => [nome, process.env[nome]]));
    for (const nome of nomes) delete process.env[nome];
    for (const [nome, valor] of Object.entries(variaveis)) process.env[nome] = String(valor);
    const caminho = require.resolve("../src/services/downloadQueueService");
    delete require.cache[caminho];
    const fila = require("../src/services/downloadQueueService");
    return { fila, restaurar() {
        delete require.cache[caminho];
        for (const nome of nomes) {
            if (anteriores[nome] === undefined) delete process.env[nome];
            else process.env[nome] = anteriores[nome];
        }
    }};
}
const adiar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("executa apenas um download simultâneo por defeito", async (t) => {
    const { fila, restaurar } = carregarFila(); t.after(restaurar);
    let ativos = 0, maximo = 0;
    await Promise.all(Array.from({ length: 5 }, () => fila.enfileirar(async () => {
        ativos++; maximo = Math.max(maximo, ativos); await adiar(15); ativos--;
    })));
    assert.equal(fila.limite(), 1);
    assert.equal(maximo, 1);
    assert.equal(fila.estadoDaFila().ativos, 0);
});

test("nunca permite mais de duas tarefas simultâneas", (t) => {
    const { fila, restaurar } = carregarFila({ DOWNLOAD_CONCURRENCY: 99 }); t.after(restaurar);
    assert.equal(fila.limite(), 2);
});

test("rejeita pedidos quando a fila de espera está cheia", async (t) => {
    const { fila, restaurar } = carregarFila({ DOWNLOAD_QUEUE_MAX_WAITING: 2 }); t.after(restaurar);
    let libertar; const bloqueio = new Promise((resolve) => { libertar = resolve; });
    const primeiro = fila.enfileirar(() => bloqueio);
    const segundo = fila.enfileirar(async () => "segundo");
    const terceiro = fila.enfileirar(async () => "terceiro");
    await assert.rejects(fila.enfileirar(async () => "excedente"), (error) => error.code === "DOWNLOAD_QUEUE_FULL");
    assert.equal(fila.estadoDaFila().aEsperar, 2);
    libertar("primeiro");
    await Promise.all([primeiro, segundo, terceiro]);
    assert.equal(fila.estadoDaFila().aEsperar, 0);
});
