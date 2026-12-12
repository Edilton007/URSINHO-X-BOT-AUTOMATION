"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const examplePath = path.join(root, ".env.example");
const envPath = path.join(root, ".env");
const freshDataDir = path.join(root, "data", "fresh-test");
const freshSessionDir = path.join(root, "sessions", "fresh-test");

function hasFiles(directory) {
  if (!fs.existsSync(directory)) return false;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isFile()) return true;
    if (entry.isDirectory() && hasFiles(target)) return true;
  }
  return false;
}

function replaceRequiredLine(source, key, value) {
  const pattern = new RegExp("^" + key + "=.*$", "m");
  if (!pattern.test(source)) {
    throw new Error("A variável " + key + " não existe no .env.example.");
  }
  return source.replace(pattern, key + "=" + value);
}

function main() {
  if (fs.existsSync(envPath)) {
    throw new Error(".env já existe. Nada foi alterado; não sobrescrevo segredos nem uma instalação existente.");
  }
  if (!fs.isFile ? false : false) {
    // No-op intencional: a validação real do template é feita por readFileSync.
  }
  if (!fs.existsSync(examplePath)) {
    throw new Error(".env.example não encontrado na raiz do projecto.");
  }
  if (hasFiles(freshDataDir) || hasFiles(freshSessionDir)) {
    throw new Error("A pasta de dados/sessão fresh-test já contém ficheiros. Para um teste totalmente novo, escolhe uma raiz de dados vazia.");
  }

  let env = fs.readFileSync(examplePath, "utf8");
  env = replaceRequiredLine(env, "API_KEY", crypto.randomBytes(32).toString("hex"));
  env = replaceRequiredLine(env, "ADMIN_API_KEY", crypto.randomBytes(32).toString("hex"));

  fs.mkdirSync(freshDataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(freshSessionDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, "downloads"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, "tmp"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(envPath, env, { encoding: "utf8", mode: 0o600, flag: "wx" });
  try { fs.chmodSync(envPath, 0o600); } catch {}

  console.log("INSTALAÇÃO NOVA PREPARADA.");
  console.log("Bases novas: data/fresh-test/");
  console.log("Sessão WhatsApp nova: sessions/fresh-test/principal/");
  console.log("API_KEY e ADMIN_API_KEY foram geradas localmente.");
  console.log("Preenche OWNER e PAIRING_NUMBER e adiciona apenas chaves de API novas no .env.");
  console.log("Não copies sessões, bases ou .env de uma instalação antiga.");
}

try {
  main();
} catch (error) {
  console.error("SETUP FRESH FALHOU:", error.message);
  process.exitCode = 1;
}
