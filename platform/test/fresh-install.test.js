"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("setup:fresh cria novas credenciais e caminhos sem tocar em dados antigos", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-fresh-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectRoot = path.resolve(__dirname, "..");
  fs.copyFileSync(path.join(projectRoot, ".env.example"), path.join(root, ".env.example"));
  const script = path.join(projectRoot, "scripts", "init-fresh-install.js");
  const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const env = fs.readFileSync(path.join(root, ".env"), "utf8");
  const apiKey = env.match(/^API_KEY=([a-f0-9]{64})$/m)?.[1];
  const adminKey = env.match(/^ADMIN_API_KEY=([a-f0-9]{64})$/m)?.[1];
  assert.ok(apiKey);
  assert.ok(adminKey);
  assert.notEqual(apiKey, adminKey);
  assert.match(env, /^BOT_DB_FILE=\.\/data\/fresh-test\/bot\.json$/m);
  assert.match(env, /^AUTOMATION_DB_FILE=\.\/data\/fresh-test\/automation\.json$/m);
  assert.match(env, /^BAILEYS_SESSION_DIR=\.\/sessions\/fresh-test$/m);
  assert.ok(fs.existsSync(path.join(root, "data", "fresh-test")));
  assert.ok(fs.existsSync(path.join(root, "sessions", "fresh-test")));
  assert.equal(fs.existsSync(path.join(root, "sessions", "principal")), false);
});

test("setup:fresh recusa sobrescrever um .env já existente", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-fresh-protected-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectRoot = path.resolve(__dirname, "..");
  fs.copyFileSync(path.join(projectRoot, ".env.example"), path.join(root, ".env.example"));
  fs.writeFileSync(path.join(root, ".env"), "KEEP_ME=true\n");
  const script = path.join(projectRoot, "scripts", "init-fresh-install.js");
  const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" });

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "KEEP_ME=true\n");
});
