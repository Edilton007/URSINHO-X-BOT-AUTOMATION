"use strict";

function normalizar(text) {
    return String(text || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[’']/g, "'")
        .replace(/\b(qro|kero|keru)\b/g, "quero")
        .replace(/\b(mandaa|manda-me)\b/g, "manda")
        .replace(/\bpa\b/g, "para")
        .replace(/\s+/g, " ")
        .trim();
}

function extrairDestino(text) {
    const matches = String(text || "").match(/(?<!\d)(?:\+?258[\s-]*)?8[45](?:[\s-]*\d){7}(?!\d)/g) || [];
    for (const match of matches) {
        let digits = match.replace(/\D/g, "");
        if (digits.startsWith("258") && digits.length === 12) digits = digits.slice(3);
        if (/^8[45]\d{7}$/.test(digits)) return digits;
    }
    return null;
}

function extrairQuantidade(text) {
    const match = String(text || "").match(/\b(\d+(?:[.,]\d+)?)\s*(gb|g|giga|gigas|gigabyte|gigabytes|mb|m|mega|megas|megabyte|megabytes)\b/i);
    if (!match) return null;
    const value = Number(match[1].replace(",", "."));
    if (!Number.isFinite(value) || value <= 0) return null;
    const unit = match[2].toLowerCase();
    const mb = ["gb", "g", "giga", "gigas", "gigabyte", "gigabytes"].includes(unit)
        ? value * 1024
        : value;
    return Number.isSafeInteger(Math.round(mb)) ? Math.round(mb) : null;
}

/**
 * Interpreta uma única mensagem, sem consultar histórico do grupo,
 * sem guardar contexto de conversa e sem autorizar operações.
 */
function analisarMensagem(input) {
    const original = String(input || "").trim();
    const text = normalizar(original);
    if (!text) return { intent: "NENHUMA", confidence: 0 };

    const destino = extrairDestino(original);
    const quantidadeMB = extrairQuantidade(text);
    const perguntaPreco = /\b(quanto|preco|custa|valor|vale)\b/.test(text);
    const perguntaPagamento = /\b(posso|pode|como|onde|qual)\b.{0,40}\b(transferir|transferencia|pagar|pagamento|depositar)\b/.test(text) ||
        /\b(transferir|transferencia|pagar|pagamento|depositar)\b/.test(text);
    const verboCompra = /\b(quero|manda|mete|envia|enviar|comprar|compra|preciso|passa|passar|transfere|transferir|net)\b/.test(text);
    const perguntaCatalogo = /\b(tens|tem|disponivel|disponibilidade|pacote|pacotes|megas|internet|net|tabela)\b/.test(text);

    if (quantidadeMB !== null && perguntaPreco) {
        return { intent: "PRECO", confidence: 0.96, quantidadeMB, destino, textoNormalizado: text };
    }
    if (quantidadeMB !== null && destino) {
        return { intent: "PEDIDO", confidence: 0.98, quantidadeMB, destino, textoNormalizado: text };
    }
    if (quantidadeMB !== null && verboCompra) {
        return { intent: "PEDIDO_INCOMPLETO", confidence: 0.88, quantidadeMB, destino: null, textoNormalizado: text };
    }
    if (perguntaPagamento) {
        return { intent: "PAGAMENTO", confidence: 0.86, quantidadeMB: null, destino, textoNormalizado: text };
    }
    if (perguntaCatalogo) {
        return { intent: "CATALOGO", confidence: 0.82, quantidadeMB: null, destino, textoNormalizado: text };
    }
    if (destino && !quantidadeMB) {
        return { intent: "NUMERO_SEM_PACOTE", confidence: 0.68, quantidadeMB: null, destino, textoNormalizado: text };
    }
    return { intent: "NENHUMA", confidence: 0, quantidadeMB, destino, textoNormalizado: text };
}

module.exports = { normalizar, extrairDestino, extrairQuantidade, analisarMensagem };
