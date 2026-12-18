"use strict";

const { isOwner, isAdmin } = require("../../services/permissionService");
const customerIdentityService = require("../../automation/services/customerIdentityService");
const orderFulfillmentService = require("../../automation/services/orderFulfillmentService");

module.exports = {
    name: "enviar",
    category: "admin-vendas",
    permission: "admin",
    description: "Executar pedido WhatsApp já aprovado pelo controlo financeiro",

    run: async (sock, m, ctx) => {
        if (!ctx.isGroup) {
            return ctx.reply("Este comando deve ser usado no grupo WhatsApp associado ao Tenant.");
        }

        const autorizado = isOwner(ctx.sender, m?.key?.participantAlt) ||
            await isAdmin(sock, ctx.chat, ctx.sender, m?.key?.participantAlt);
        if (!autorizado) {
            return ctx.reply("Apenas o proprietário ou administradores do grupo podem executar este comando.");
        }

        const orderId = String(ctx.args?.[0] || "").trim();
        if (!orderId) {
            return ctx.reply(
                "USO: .enviar ID_DO_PEDIDO\n\n" +
                "O comando só executa um pedido existente cujo pagamento já foi confirmado. " +
                "Não aceita número e quantidade como autorização directa e não contorna a revisão financeira."
            );
        }

        const tenant = customerIdentityService.resolverTenantGrupo(ctx.chat);
        if (!tenant?.ok) {
            return ctx.reply("Este grupo não está associado a um Tenant activo. Nenhuma transferência foi iniciada.");
        }

        const resultado = orderFulfillmentService.cumprirPedidoPago(orderId, tenant.tenantId);
        if (resultado?.error) {
            return ctx.reply(
                "⚠️ *PEDIDO NÃO EXECUTADO*\n" +
                (resultado.error || "Não foi possível validar o pedido.") +
                "\n\nNenhuma transferência foi autorizada por este comando."
            );
        }

        return ctx.reply(
            "📤 *PEDIDO ENCAMINHADO PARA EXECUÇÃO*\n" +
            "🆔 Pedido: *" + orderId + "*\n" +
            "Estado: *" + (resultado.operation?.estado || resultado.operacao?.estado || "A validar") + "*\n\n" +
            "O resultado só será comunicado como concluído depois da evidência do Agent e validação do Backend."
        );
    }
};
