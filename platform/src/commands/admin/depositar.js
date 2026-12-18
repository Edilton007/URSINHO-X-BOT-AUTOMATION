"use strict";

const { isOwner, isAdmin } = require("../../services/permissionService");
const customerIdentityService = require("../../automation/services/customerIdentityService");
const walletService = require("../../automation/services/walletService");

function normalizarNumero(value) {
    let numero = String(value || "").replace(/\D/g, "");
    if (numero.startsWith("258") && numero.length === 12) numero = numero.slice(3);
    return /^8[2-7]\d{7}$/.test(numero) ? "258" + numero : null;
}

module.exports = {
    name: "depositar",
    aliases: ["creditarcarteira"],
    category: "admin-vendas",
    permission: "admin",
    description: "Creditar carteira de cliente após confirmação manual do pagamento",

    run: async (sock, m, ctx) => {
        if (!ctx.isGroup) {
            return ctx.reply("Este comando deve ser usado no grupo WhatsApp associado ao Tenant.");
        }

        const autorizado = isOwner(ctx.sender, m?.key?.participantAlt) ||
            await isAdmin(sock, ctx.chat, ctx.sender, m?.key?.participantAlt);
        if (!autorizado) {
            return ctx.reply("Apenas o proprietário ou administradores do grupo podem creditar carteiras.");
        }

        const args = Array.isArray(ctx.args) ? ctx.args : [];
        if (args.length < 6 || String(args[4] || "").toUpperCase() !== "CONFIRMADO") {
            return ctx.reply(
                "USO: .depositar número valor referência método CONFIRMADO motivo\n\n" +
                "Exemplo: .depositar 841234567 350 DLI9T398XA EMOLA CONFIRMADO Pagamento verificado no SMS da operadora.\n\n" +
                "Só use CONFIRMADO depois de verificar a entrada real do dinheiro. Referências repetidas não geram novo crédito."
            );
        }

        const tenant = customerIdentityService.resolverTenantGrupo(ctx.chat);
        if (!tenant?.ok) {
            return ctx.reply("Este grupo não está associado a um Tenant activo. Nenhum crédito foi lançado.");
        }

        const numero = normalizarNumero(args[0]);
        const valor = Number(String(args[1] || "").replace(",", "."));
        const referencia = String(args[2] || "").trim();
        const metodo = String(args[3] || "").trim().toUpperCase();
        const motivo = args.slice(5).join(" ").trim();

        if (!numero || !Number.isFinite(valor) || valor <= 0 || valor > 100000000 ||
            !referencia || !["MPESA", "EMOLA", "MKESH", "BANCO", "MANUAL"].includes(metodo) ||
            motivo.length < 8) {
            return ctx.reply("Dados inválidos. Confirma o número, valor, referência, método e motivo de verificação.");
        }

        const contacto = customerIdentityService.registarContacto(numero + "@s.whatsapp.net", "", false);
        if (!contacto?.ok) {
            return ctx.reply("Não foi possível identificar o cliente. Nenhum crédito foi lançado.");
        }

        const resultado = walletService.depositarCarteira({
            tenantId: tenant.tenantId,
            customerId: contacto.cliente.id,
            valorCentavos: Math.round(valor * 100),
            referenciaPagamento: referencia,
            metodoPagamento: metodo,
            pagamentoVerificado: true,
            por: String(ctx.sender || "ADM").slice(0, 80),
            motivo
        });

        if (resultado.error) {
            return ctx.reply("CRÉDITO NÃO EFECTUADO\n" + resultado.error + "\nNenhum saldo foi acrescentado.");
        }

        const saldoAtual = Number(resultado.saldo?.disponivelCentavos || 0);
        const saldoAnterior = resultado.repetido
            ? saldoAtual
            : saldoAtual - Math.round(valor * 100);
        const mt = centavos => (centavos / 100).toFixed(2);

        const confirmationMessage =
            "✅ *DEPÓSITO CONFIRMADO COM SUCESSO*\n" +
            "━━━━━━━━━━━━━━━━━━\n" +
            "💰 Saldo anterior: *" + mt(saldoAnterior) + " MT*\n" +
            "➕ Depósito: *" + mt(Math.round(valor * 100)) + " MT*\n" +
            "🏦 Total disponível: *" + mt(saldoAtual) + " MT*\n" +
            "🧾 Referência: *" + referencia + "*\n" +
            "━━━━━━━━━━━━━━━━━━\n" +
            "_✨ URSINHO X BOT AUTOMATION · Movimento registado no ledger._";

        let customerNotified = false;
        if (!resultado.repetido) {
            try {
                await sock.sendMessage(numero + "@s.whatsapp.net", { text: confirmationMessage });
                customerNotified = true;
            } catch (error) {
                console.warn("[DEPOSITAR] Crédito registado, mas não foi possível notificar o cliente:", error?.message || error);
            }
        }

        return ctx.reply(
            (resultado.repetido ? "⚠️ *REFERÊNCIA JÁ PROCESSADA*\n" : "✅ *DEPÓSITO CONFIRMADO*\n") +
            "━━━━━━━━━━━━━━━━━━\n" +
            "📞 Cliente: *" + numero.slice(3) + "*\n" +
            "💳 Método: *" + metodo + "*\n" +
            "🧾 Referência: *" + referencia + "*\n" +
            "💰 Saldo anterior: *" + mt(saldoAnterior) + " MT*\n" +
            "➕ Depósito: *" + mt(Math.round(valor * 100)) + " MT*\n" +
            "🏦 Saldo disponível: *" + mt(saldoAtual) + " MT*\n" +
            "━━━━━━━━━━━━━━━━━━\n" +
            (resultado.repetido ? "Referência já contabilizada; não foi criado novo crédito." :
                customerNotified ? "Cliente notificado por mensagem privada." :
                "Crédito registado, mas a notificação privada não foi entregue.") +
            "\n_URSINHO X BOT AUTOMATION · Movimento registado no ledger._"
        );
    }
};
