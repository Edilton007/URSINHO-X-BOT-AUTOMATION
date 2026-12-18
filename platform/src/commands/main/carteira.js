"use strict";

const customerIdentityService = require("../../automation/services/customerIdentityService");
const walletService = require("../../automation/services/walletService");

function formatarMT(centavos) {
    return (Number(centavos || 0) / 100).toFixed(2) + " MT";
}

function formatarData(value) {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
    return new Date(timestamp).toLocaleString("pt-PT", { timeZone: "Africa/Maputo" });
}

module.exports = {
    name: "carteira",
    aliases: ["extrato"],
    category: "cliente",
    description: "Consultar o saldo e os últimos movimentos da própria carteira",

    run: async (sock, m, ctx) => {
        if (Array.isArray(ctx.args) && ctx.args.length) {
            return ctx.reply("Por segurança, só podes consultar a tua própria carteira. Usa apenas .carteira ou .extrato.");
        }

        const association = ctx.isGroup
            ? customerIdentityService.resolverTenantGrupo(ctx.chat)
            : customerIdentityService.resolverTenantPrivado(ctx.sender);
        if (!association?.ok) {
            return ctx.reply("Não foi possível identificar uma carteira associada a este Tenant. Usa o grupo comercial ou contacta o administrador.");
        }

        const contact = customerIdentityService.registarContacto(ctx.sender, ctx.pushName, false);
        if (!contact?.ok) return ctx.reply("Não foi possível validar a tua identidade WhatsApp.");
        const wallet = walletService.consultarCarteira(association.tenantId, contact.cliente.id);
        if (!wallet?.ok) {
            return ctx.reply("Ainda não tens uma carteira activa neste Tenant. Contacta o administrador.");
        }

        const saldo = wallet.saldo || {};
        const movimentos = Array.isArray(wallet.movimentos) ? wallet.movimentos.slice(0, 5) : [];
        const history = movimentos.length
            ? movimentos.map(item => {
                const tipo = String(item.tipo || item.type || item.acao || "MOVIMENTO").replace(/_/g, " ");
                const amount = item.valorCentavos ?? item.amountCentavos ?? item.amount ?? 0;
                const reference = String(item.referenciaPagamento || item.reference || item.id || "").slice(0, 22);
                const date = formatarData(item.criadoEmMs || item.createdAtMs || item.timestamp);
                return "• *" + tipo + "* · " + formatarMT(Math.abs(Number(amount))) +
                    (date ? "\n  " + date : "") +
                    (reference ? "\n  Ref.: " + reference : "");
            }).join("\n")
            : "Ainda não existem movimentos registados.";

        return ctx.reply(
            "👛 *A TUA CARTEIRA URSINHO*\n━━━━━━━━━━━━━━━━━━\n" +
            "💰 Disponível: *" + formatarMT(saldo.disponivelCentavos) + "*\n" +
            "🔒 Reservado: *" + formatarMT(saldo.reservadoCentavos) + "*\n" +
            "🏦 Total: *" + formatarMT(Number(saldo.disponivelCentavos || 0) + Number(saldo.reservadoCentavos || 0)) + "*\n" +
            "━━━━━━━━━━━━━━━━━━\n📜 *ÚLTIMOS MOVIMENTOS*\n" + history +
            "\n━━━━━━━━━━━━━━━━━━\n_Valores e movimentos consultados no Backend._"
        );
    }
};
