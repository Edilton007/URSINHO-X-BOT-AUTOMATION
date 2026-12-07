"use strict";
const fs = require("node:fs");
const path = require("node:path");

const { detectarLayout } = require("./lib/layout");

// Modos:
//  - estrito (repositório, ou --pacote numa pasta de extracção): procura .env, sessões,
//    bases operacionais, dependências e chaves privadas. Serve para validar um pacote
//    ANTES de o enviar.
//  - servidor (pasta achatada, sem --pacote): nunca lê .env, sessions/, node_modules/
//    nem bases de dados persistentes. Só inspecciona as pastas de código à procura de
//    APKs e chaves privadas. Não apaga nem altera nada em nenhum modo.
const layout = detectarLayout(path.resolve(__dirname, ".."));
const estrito = layout.modo === "repositorio" || process.argv.includes("--pacote");
const ROOT = layout.raiz;
const forbiddenDirs = new Set([
  ".git", "node_modules", ".gradle", "build", "sessions", "restore-staging",
  "downloads", "tmp", "logs"
]);
const forbiddenFiles = [];
const sensitiveDbNames = new Set([
  "db.json", "sales.json", "automation.json", "automationOrders.json", "usedReceipts.json"
]);
const sensitiveExtensions = new Set([".jks", ".keystore", ".p12", ".pfx", ".pem"]);

function walk(dir, relative = "") {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) { forbiddenFiles.push(`${relative || "."}: não foi possível ler (${error.message})`); return; }
  for (const entry of entries) {
    const rel = path.posix.join(relative, entry.name);
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (relative === "" && entry.name === ".git") continue;
      if (forbiddenDirs.has(entry.name)) {
        forbiddenFiles.push(`${rel}/ (diretório de execução/dependências)`);
        continue;
      }
      walk(abs, rel);
      continue;
    }
    if (!entry.isFile()) continue;
    const name = entry.name;
    if ((name === ".env" || name.startsWith(".env.")) && name !== ".env.example") {
      forbiddenFiles.push(`${rel} (ficheiro de ambiente privado)`);
      continue;
    }
    if (sensitiveDbNames.has(name)) forbiddenFiles.push(`${rel} (base operacional; não empacotar)`);
    if (sensitiveExtensions.has(path.extname(name).toLowerCase()) || name === "id_rsa") {
      forbiddenFiles.push(`${rel} (possível chave/certificado privado)`);
    }
    if ([".apk", ".aab"].includes(path.extname(name).toLowerCase())) {
      forbiddenFiles.push(`${rel} (binário Android de build; distribuir separadamente)`);
    }
  }
}

const PASTAS_DE_CODIGO = ["src", "scripts", "master-admin", "painel", "storefront", "site", "automation", "docs", "test"];
const IGNORADAS_NO_SERVIDOR = new Set([...forbiddenDirs, "cache", "media"]);

function walkCodigo(dir, relative) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) { forbiddenFiles.push(`${relative}: não foi possível ler (${error.message})`); return; }
  for (const entry of entries) {
    const rel = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORADAS_NO_SERVIDOR.has(entry.name)) walkCodigo(path.join(dir, entry.name), rel);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (sensitiveExtensions.has(ext) || entry.name === "id_rsa") forbiddenFiles.push(`${rel} (possível chave/certificado privado)`);
    if ([".apk", ".aab"].includes(ext)) forbiddenFiles.push(`${rel} (binário Android; distribuir separadamente)`);
  }
}

if (estrito) {
  walk(ROOT);
} else {
  for (const pasta of PASTAS_DE_CODIGO) {
    const abs = path.join(ROOT, pasta);
    if (fs.existsSync(abs)) walkCodigo(abs, pasta);
  }
}
if (forbiddenFiles.length) {
  console.error("HIGIENE DE RELEASE: FALHOU. Remova os seguintes itens antes de empacotar:");
  for (const item of forbiddenFiles) console.error(` - ${item}`);
  process.exitCode = 1;
} else {
  console.log(estrito
    ? "HIGIENE DE RELEASE: aprovada. Não foram encontrados .env, sessões, bases operacionais, dependências ou chaves privadas no pacote."
    : "HIGIENE (servidor): aprovada. Só foram inspeccionadas as pastas de código; .env, sessions, node_modules e bases de dados não foram lidos.");
}
