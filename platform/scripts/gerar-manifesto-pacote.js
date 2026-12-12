"use strict";

// Gera SHA256SUMS-PACOTE.txt para o ZIP de instalação (conteúdo de platform/ achatado).
// Recusa gerar se a pasta tiver .env, sessões, dependências ou bases de dados: o pacote
// só pode conter código. Não inclui package-lock.json (o npm pode reescrevê-lo no
// servidor) nem o próprio manifesto.
//
// Uso: node scripts/gerar-manifesto-pacote.js [pasta]   (por omissão, a pasta platform/)

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const alvo = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const NOME = "SHA256SUMS-PACOTE.txt";
const PROIBIDAS = new Set([".git", "node_modules", "sessions", "downloads", "tmp", "logs", "restore-staging"]);
const BASES = new Set(["db.json", "sales.json", "automation.json", "automationOrders.json", "usedReceipts.json", "ledger.json"]);
const IGNORADOS = new Set([NOME, "package-lock.json"]);

function eArtefactoOperacional(rel, nome) {
  const caminho = rel.split("/");
  const prefixo = caminho.slice(0, -1).join("/");
  const basesOperacionais = new Set(["db.json", "sales.json", "automationOrders.json", "usedReceipts.json", "ledger.json"]);
  const baseOperacional = [...basesOperacionais].some((base) => nome === base || nome.startsWith(`${base}.`) || nome.startsWith(`${base}- `.trim()));
  return BASES.has(nome)
    || /(?:\.bak(?:-|$)|\.backup(?:-|$)|\.tmp$|\.corrompido-)/i.test(nome)
    || (prefixo === "src/automation/database" && nome.startsWith("automation.json"))
    || (prefixo === "src/database" && baseOperacional);
}

const proibidos = [];
const ficheiros = [];

function walk(dir, relativo = "") {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relativo ? `${relativo}/${entrada.name}` : entrada.name;
    if (entrada.isDirectory()) {
      if (PROIBIDAS.has(entrada.name)) { proibidos.push(`${rel}/`); continue; }
      walk(path.join(dir, entrada.name), rel);
      continue;
    }
    if (!entrada.isFile()) continue;
    if ((entrada.name === ".env" || entrada.name.startsWith(".env.")) && entrada.name !== ".env.example") { proibidos.push(rel); continue; }
    if (BASES.has(entrada.name) || entrada.name.endsWith(".tmp") || entrada.name.includes(".corrompido-")) { proibidos.push(rel); continue; }
    if (IGNORADOS.has(entrada.name) && !relativo) continue;
    ficheiros.push(rel);
  }
}

walk(alvo);

if (proibidos.length) {
  console.error("MANIFESTO DO PACOTE: FALHOU. A pasta tem itens que não podem ir no pacote:");
  for (const item of proibidos) console.error(` - ${item}`);
  process.exit(1);
}

const linhas = ficheiros
  .sort()
  .map((rel) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(alvo, ...rel.split("/")))).digest("hex")}  ./${rel}`);

fs.writeFileSync(path.join(alvo, NOME), `${linhas.join("\n")}\n`);
console.log(`MANIFESTO DO PACOTE: ${linhas.length} ficheiro(s) em ${NOME}.`);
