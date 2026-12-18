"use strict";

const customerIdentityService = require("../../automation/services/customerIdentityService");
const storefrontService = require("../../automation/services/storefrontService");

function quantidadeEmMB(value) {
    const raw = String(value || "").trim().toLowerCase().replace(",", ".");
    const match = raw.match(/^(\d+(?:\.\d+)?)\s*(mb|gb)?$/);
    if (!match) return null;
    const number = Number(match[1]);
    const unit = match[2] || "mb";
    const mb = unit === "gb" ? number * 1024 : number;
    return Number.isSafeInteger(mb) && mb >= 100 && mb <= 10240 ? mb : null;
}

function money(value) {
    const number = Number(String(value || "").replace(",", "."));
    return Number.isFinite(number) && number > 0 ? number : null;
}

module.exports = {
    name: "pacote",
    aliases: ["pacotes"],
    category: "admin-vendas",
    permission: "admin",
    description: "Gerir pacotes estruturados do catálogo Tenant",

    run: async (sock, m, ctx) => {
        if (!ctx.isGroup) return ctx.reply("Usa este comando no grupo WhatsApp associado ao Tenant.");
        const association = customerIdentityService.resolverTenantGrupo(ctx.chat);
        if (!association?.ok) return ctx.reply("Este grupo ainda não está associado a um Tenant activo.");
        const args = Array.isArray(ctx.args) ? ctx.args : [];
        const action = String(args[0] || "listar").toLowerCase();
        const tenantId = association.tenantId;

        if (action === "listar" || action === "lista") {
            const products = storefrontService.listarProdutos(tenantId, true);
            if (!products.length) return ctx.reply("Ainda não existem pacotes estruturados neste Tenant.\nUsa: .pacote adicionar 10GB 10240 175 MENSAL 30");
            const lines = products.map(p =>
                (p.ativo ? "🟢" : "⚪") + " *" + p.nome + "* · " +
                p.quantidadeMB + " MB · " + Number(p.precoMT).toFixed(2) + " MT · ID " + p.id
            );
            return ctx.reply("📦 *CATÁLOGO DE PACOTES*\n━━━━━━━━━━━━━━━━━━\n" + lines.join("\n") +
                "\n━━━━━━━━━━━━━━━━━━\n🟢 Activo · ⚪ Desactivado");
        }

        if (action === "adicionar" || action === "add") {
            const categories = new Set(["DIARIO", "SEMANAL", "MENSAL", "PERSONALIZADO", "NAO_DEFINIDA"]);
            const categoryIndex = args.length > 1 && categories.has(String(args[args.length - 1]).toUpperCase())
                ? args.length - 1
                : (args.length > 2 && categories.has(String(args[args.length - 2]).toUpperCase()) &&
                    /^\d+$/.test(String(args[args.length - 1])) ? args.length - 2 : -1);
            if (categoryIndex < 3) {
                return ctx.reply("Uso: .pacote adicionar NOME... QUANTIDADE PREÇO CATEGORIA [VALIDADE_DIAS]\nEx.: .pacote adicionar Pacote 10 GB 10240 175 MENSAL 30");
            }
            const nome = args.slice(1, categoryIndex - 2).join(" ").trim();
            const quantidadeMB = quantidadeEmMB(args[categoryIndex - 2]);
            const precoMT = money(args[categoryIndex - 1]);
            const categoria = String(args[categoryIndex] || "NAO_DEFINIDA").toUpperCase();
            const validadeDias = categoryIndex + 1 < args.length ? Number(args[categoryIndex + 1]) : undefined;
            if (!nome || !quantidadeMB || !precoMT) return ctx.reply("Nome, quantidade (MB/GB) ou preço inválido.");
            const result = storefrontService.criarProduto(tenantId, { nome, quantidadeMB, precoMT, categoria, validadeDias });
            if (result.error) return ctx.reply("Não foi possível adicionar o pacote: " + result.error);
            return ctx.reply("✅ *PACOTE ADICIONADO AO CATÁLOGO CENTRAL*\n📦 " + result.produto.nome +
                "\n💾 " + result.produto.quantidadeMB + " MB\n💰 " + result.produto.precoMT.toFixed(2) +
                " MT\n🆔 " + result.produto.id + "\n\nA alteração fica disponível no Tenant App.");
        }

if (action === "desativar" || action === "ativar") {
            const productId = String(args[1] || "").trim();
            if (!productId) return ctx.reply("Indica o ID do pacote. Usa .pacote listar.");
            const result = storefrontService.atualizarProduto(tenantId, productId, { ativo: action === "ativar" });
            if (result.error) return ctx.reply(result.error);
            return ctx.reply((action === "ativar" ? "🟢 Pacote activado: " : "⚪ Pacote desactivado: ") + result.produto.nome);
        }

        if (action === "editar") {
            const productId = String(args[1] || "").trim();
            const field = String(args[2] || "").toLowerCase();
            const value = args[3];
            if (!productId || !field || value === undefined) {
                return ctx.reply("Uso: .pacote editar ID nome|quantidade|preco|categoria|validade VALOR");
            }
            const fields = {
                nome: "nome",
                quantidade: "quantidadeMB",
                mb: "quantidadeMB",
                preco: "precoMT",
                categoria: "categoria",
                validade: "validadeDias"
            };
            const key = fields[field];
            if (!key) return ctx.reply("Campo inválido. Usa nome, quantidade, preco, categoria ou validade.");
            let parsed = value;
            if (key === "quantidadeMB") parsed = quantidadeEmMB(value);
            if (key === "precoMT") parsed = money(value);
            if (key === "validadeDias") parsed = Number(value);
            if (parsed == null || (key === "validadeDias" && !Number.isSafeInteger(parsed))) return ctx.reply("Valor inválido para o campo indicado.");
            const result = storefrontService.atualizarProduto(tenantId, productId, { [key]: parsed });
            if (result.error) return ctx.reply("Não foi possível editar o pacote: " + result.error);
            return ctx.reply("✅ Pacote actualizado no catálogo central.\n📦 " + result.produto.nome +
                "\n💾 " + result.produto.quantidadeMB + " MB\n💰 " + result.produto.precoMT.toFixed(2) + " MT");
        }

        return ctx.reply("Acções: .pacote listar | adicionar | editar | activar | desativar");
    }
};
