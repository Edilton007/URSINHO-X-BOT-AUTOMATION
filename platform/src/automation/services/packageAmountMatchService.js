"use strict";

const storefrontService = require("./storefrontService");

function toCentavos(value) {
    const amount = typeof value === "string"
        ? Number(value.trim().replace(",", "."))
        : Number(value);

    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
        return null;
    }

    const centavos = Math.round(amount * 100);
    return Number.isSafeInteger(centavos) && centavos > 0
        ? centavos
        : null;
}

function produtoPublico(produto) {
    return {
        id: String(produto.id),
        nome: String(produto.nome || "Pacote sem nome"),
        quantidadeMB: Number(produto.quantidadeMB),
        precoCentavos: toCentavos(produto.precoMT),
        precoMT: Number(produto.precoMT),
        categoria: String(produto.categoria || "NAO_DEFINIDA"),
        validadeDias: Number.isSafeInteger(produto.validadeDias)
            ? produto.validadeDias
            : null
    };
}

/**
 * Encontra pacotes activos cujo preço corresponde exactamente ao pagamento.
 *
 * Este serviço apenas consulta o catálogo. Não credita, reserva nem debita
 * carteira e nunca cria operações telecom. A confirmação financeira e a
 * escolha do cliente pertencem aos fluxos próprios de pagamento/checkout.
 */
function resolverPacotesPorValor({
    tenantId,
    valorMT,
    limiteAlternativas = 5
} = {}) {
    const tenant = String(tenantId || "").trim();
    if (!tenant) {
        return {
            ok: false,
            code: "TENANT_REQUIRED",
            error: "Tenant não informado."
        };
    }

    const valorCentavos = toCentavos(valorMT);
    if (valorCentavos === null) {
        return {
            ok: false,
            code: "PAYMENT_AMOUNT_INVALID",
            error: "O valor recebido é inválido."
        };
    }

    const limite = Number.isSafeInteger(limiteAlternativas)
        ? Math.min(10, Math.max(1, limiteAlternativas))
        : 5;

    let catalogo;
    try {
        catalogo = storefrontService.listarProdutos(tenant, false);
    } catch (error) {
        return {
            ok: false,
            code: "CATALOG_UNAVAILABLE",
            error: "Não foi possível consultar o catálogo neste momento."
        };
    }

    const produtos = (Array.isArray(catalogo) ? catalogo : [])
        .filter(produto =>
            produto &&
            produto.tenantId === tenant &&
            produto.ativo === true &&
            Number.isSafeInteger(Number(produto.quantidadeMB)) &&
            Number(produto.quantidadeMB) > 0 &&
            toCentavos(produto.precoMT) !== null
        )
        .map(produtoPublico)
        .sort((a, b) =>
            a.quantidadeMB - b.quantidadeMB ||
            a.precoCentavos - b.precoCentavos ||
            a.id.localeCompare(b.id)
        );

    if (!produtos.length) {
        return {
            ok: true,
            estado: "CATALOGO_SEM_PACOTES",
            valorCentavos,
            correspondencias: [],
            alternativas: [],
            exigeEscolhaCliente: true,
            semDebito: true
        };
    }

    const correspondencias = produtos.filter(
        produto => produto.precoCentavos === valorCentavos
    );

    if (correspondencias.length === 1) {
        return {
            ok: true,
            estado: "CORRESPONDENCIA_UNICA",
            valorCentavos,
            correspondencias,
            alternativas: [],
            exigeConfirmacaoCliente: true,
            semDebito: true
        };
    }

    if (correspondencias.length > 1) {
        return {
            ok: true,
            estado: "MULTIPLAS_CORRESPONDENCIAS",
            valorCentavos,
            correspondencias,
            alternativas: [],
            exigeEscolhaCliente: true,
            semDebito: true
        };
    }

    const alternativas = produtos
        .map(produto => {
            const diferencaCentavos = Math.abs(
                produto.precoCentavos - valorCentavos
            );
            return {
                ...produto,
                diferencaCentavos,
                diferencaMT: diferencaCentavos / 100,
                tipoDiferenca: produto.precoCentavos > valorCentavos
                    ? "FALTA"
                    : "SOBRA"
            };
        })
        .sort((a, b) =>
            a.diferencaCentavos - b.diferencaCentavos ||
            a.precoCentavos - b.precoCentavos ||
            a.quantidadeMB - b.quantidadeMB
        )
        .slice(0, limite);

    return {
        ok: true,
        estado: "SEM_CORRESPONDENCIA",
        valorCentavos,
        correspondencias: [],
        alternativas,
        exigeEscolhaCliente: true,
        semDebito: true
    };
}

module.exports = {
    toCentavos,
    resolverPacotesPorValor
};
