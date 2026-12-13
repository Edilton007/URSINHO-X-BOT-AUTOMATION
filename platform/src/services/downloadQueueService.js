// CPU-aware download and conversion queue for small hosting plans.
const { garantirEspaco } = require("./cleanupService");

const CONCORRENCIA_PADRAO = 1;
const CONCORRENCIA_MAXIMA = 2;
const FILA_PADRAO = 10;
const FILA_MAXIMA = 50;

function inteiroEnv(nome, padrao, minimo, maximo) {
    const valor = Number(process.env[nome]);
    if (!Number.isSafeInteger(valor) || valor < minimo) return padrao;
    return Math.min(valor, maximo);
}

function limite() {
    return inteiroEnv("DOWNLOAD_CONCURRENCY", CONCORRENCIA_PADRAO, 1, CONCORRENCIA_MAXIMA);
}

function limiteFila() {
    return inteiroEnv("DOWNLOAD_QUEUE_MAX_WAITING", FILA_PADRAO, 1, FILA_MAXIMA);
}

let ativos = 0;
const espera = [];

function proximo() {
    while (ativos < limite() && espera.length) {
        const tarefa = espera.shift();
        ativos++;
        Promise.resolve()
            .then(() => {
                garantirEspaco();
                return tarefa.executar();
            })
            .then(
                (resultado) => {
                    ativos = Math.max(0, ativos - 1);
                    proximo();
                    tarefa.resolve(resultado);
                },
                (error) => {
                    ativos = Math.max(0, ativos - 1);
                    proximo();
                    tarefa.reject(error);
                }
            );
    }
}

function enfileirar(fn) {
    if (typeof fn !== "function") {
        return Promise.reject(new TypeError("A tarefa da fila tem de ser uma função."));
    }
    return new Promise((resolve, reject) => {
        if (espera.length >= limiteFila() && ativos >= limite()) {
            const error = new Error("Servidor temporariamente ocupado com outros downloads. Tente novamente dentro de instantes.");
            error.code = "DOWNLOAD_QUEUE_FULL";
            reject(error);
            return;
        }
        espera.push({ executar: fn, resolve, reject });
        proximo();
    });
}

function comFila(fn) {
    return (...args) => enfileirar(() => fn(...args));
}

function estadoDaFila() {
    return { ativos, aEsperar: espera.length, limite: limite(), limiteFila: limiteFila() };
}

module.exports = { enfileirar, comFila, estadoDaFila, limite, limiteFila };
