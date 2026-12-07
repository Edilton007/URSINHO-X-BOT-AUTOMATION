"use strict";

// Os scripts de higiene, preflight e integridade têm de funcionar nas duas estruturas
// (repositório com platform/ e pacote achatado no servidor) e nunca podem ler, listar
// ou alterar .env, sessões e bases de dados persistentes de um servidor.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPTS = path.resolve(__dirname, "..", "scripts");

function tmp(nome) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ursinho-${nome}-`));
}

function codigoMinimo(dir) {
  fs.mkdirSync(path.join(dir, "src", "database"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "automation", "database"), { recursive: true });
  fs.cpSync(SCRIPTS, path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{\"name\":\"x\"}\n");
  fs.writeFileSync(path.join(dir, "src", "index.js"), "\"use strict\";\n");
  fs.writeFileSync(path.join(dir, "src", "database", "database.js"), "\"use strict\";\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(dir, "src", "database", "cantadas.json"), "[]\n");
  fs.writeFileSync(path.join(dir, "src", "automation", "database", "automationDb.js"), "\"use strict\";\nmodule.exports = {};\n");
}

function dadosDoServidor(dir) {
  const ficheiros = {
    ".env": "OWNER=258840000000\nADMIN_API_KEY=segredo\n",
    "sessions/creds.json": "{\"sessao\":true}",
    "src/database/db.json": "{\"clientes\":1}",
    "src/database/sales.json": "{\"vendas\":2}",
    "src/database/automationOrders.json": "{\"pedidos\":3}",
    "src/database/usedReceipts.json": "{}",
    "src/automation/database/automation.json": "{\"tenants\":4}",
    "src/automation/database/ledger.json": "{\"versao\":1,\"entries\":[]}",
    "node_modules/dependencia/index.js": "module.exports = 1;\n"
  };
  const hashes = {};
  for (const [rel, conteudo] of Object.entries(ficheiros)) {
    const abs = path.join(dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, conteudo);
    hashes[rel] = crypto.createHash("sha256").update(conteudo).digest("hex");
  }
  return hashes;
}

function hashesAgora(dir, hashes) {
  const agora = {};
  for (const rel of Object.keys(hashes)) {
    const abs = path.join(dir, ...rel.split("/"));
    agora[rel] = fs.existsSync(abs) ? crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex") : null;
  }
  return agora;
}

function correr(dir, script, args = []) {
  return spawnSync(process.execPath, [path.join(dir, "scripts", script), ...args], { cwd: dir, encoding: "utf8" });
}

test("servidor: a higiene aprova e não toca em .env, sessões, bases nem dependências", () => {
  const dir = tmp("servidor");
  codigoMinimo(dir);
  const antes = dadosDoServidor(dir);

  const r = correr(dir, "check-release-hygiene.js");

  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /HIGIENE \(servidor\)/);
  assert.deepEqual(hashesAgora(dir, antes), antes);
});

test("servidor: a higiene não chega a listar sessões nem .env (pastas sem permissão)", { skip: process.platform === "win32" || (process.getuid && process.getuid() === 0) }, () => {
  const dir = tmp("bloqueado");
  codigoMinimo(dir);
  dadosDoServidor(dir);
  fs.chmodSync(path.join(dir, "sessions"), 0o000);
  fs.chmodSync(path.join(dir, ".env"), 0o000);

  try {
    const r = correr(dir, "check-release-hygiene.js");
    assert.equal(r.status, 0, r.stderr + r.stdout);
  } finally {
    fs.chmodSync(path.join(dir, "sessions"), 0o700);
    fs.chmodSync(path.join(dir, ".env"), 0o600);
  }
});

test("servidor: a higiene continua a apanhar APK e chaves privadas no código", () => {
  const dir = tmp("apk");
  codigoMinimo(dir);
  fs.writeFileSync(path.join(dir, "src", "app-debug.apk"), "x");
  fs.writeFileSync(path.join(dir, "src", "chave.pem"), "x");

  const r = correr(dir, "check-release-hygiene.js");

  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /app-debug\.apk/);
  assert.match(r.stderr, /chave\.pem/);
});

test("pacote: --pacote recusa .env, sessões e bases, e aprova uma pasta só com código", () => {
  const limpo = tmp("pacote-limpo");
  codigoMinimo(limpo);
  const ok = correr(limpo, "check-release-hygiene.js", ["--pacote"]);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.match(ok.stdout, /HIGIENE DE RELEASE: aprovada/);

  const sujo = tmp("pacote-sujo");
  codigoMinimo(sujo);
  dadosDoServidor(sujo);
  const mau = correr(sujo, "check-release-hygiene.js", ["--pacote"]);
  assert.notEqual(mau.status, 0);
  assert.match(mau.stderr, /\.env/);
  assert.match(mau.stderr, /sessions/);
  assert.match(mau.stderr, /db\.json/);
});

test("repositório: continua estrito e olha para a raiz do repositório", () => {
  const raiz = tmp("repo");
  fs.mkdirSync(path.join(raiz, "android"));
  fs.writeFileSync(path.join(raiz, "SHA256SUMS.txt"), "");
  const plataforma = path.join(raiz, "platform");
  fs.mkdirSync(plataforma);
  codigoMinimo(plataforma);

  assert.equal(correr(plataforma, "check-release-hygiene.js").status, 0);

  fs.writeFileSync(path.join(raiz, ".env"), "SEGREDO=1\n");
  const r = correr(plataforma, "check-release-hygiene.js");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /\.env/);
});

test("pacote: o manifesto do pacote verifica o código e ignora os dados do servidor", () => {
  const dir = tmp("integridade");
  codigoMinimo(dir);

  const gerar = correr(dir, "gerar-manifesto-pacote.js", [dir]);
  assert.equal(gerar.status, 0, gerar.stderr + gerar.stdout);

  const dados = dadosDoServidor(dir);
  const ok = correr(dir, "verify-sha256-manifest.js");
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.deepEqual(hashesAgora(dir, dados), dados);

  fs.appendFileSync(path.join(dir, "src", "index.js"), "// alterado\n");
  const mau = correr(dir, "verify-sha256-manifest.js");
  assert.notEqual(mau.status, 0);
  assert.match(mau.stderr, /hash divergente/);
});

test("pacote: o gerador recusa uma pasta com .env, sessões ou bases", () => {
  const dir = tmp("gerador");
  codigoMinimo(dir);
  dadosDoServidor(dir);

  const r = correr(dir, "gerar-manifesto-pacote.js", [dir]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /não podem ir no pacote/);
});

test("servidor: o preflight não corre testes, não toca nos dados e aprova", () => {
  const dir = tmp("preflight");
  codigoMinimo(dir);
  assert.equal(correr(dir, "gerar-manifesto-pacote.js", [dir]).status, 0);
  const antes = dadosDoServidor(dir);

  const r = correr(dir, "preflight.js");

  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Modo servidor: testes automatizados não correm aqui/);
  assert.doesNotMatch(r.stdout, /=== Testes automatizados Node\.js ===/);
  assert.match(r.stdout, /PRÉ-VALIDAÇÃO: aprovada/);
  assert.deepEqual(hashesAgora(dir, antes), antes);
});

test("servidor: o preflight falha se o código foi alterado depois de empacotado", () => {
  const dir = tmp("preflight-mau");
  codigoMinimo(dir);
  correr(dir, "gerar-manifesto-pacote.js", [dir]);
  fs.appendFileSync(path.join(dir, "src", "index.js"), "// alterado\n");

  const r = correr(dir, "preflight.js");

  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Integridade do pacote/);
});
