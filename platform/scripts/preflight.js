"use strict";
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { detectarLayout } = require("./lib/layout");
const root = path.resolve(__dirname, "..");
const layout = detectarLayout(root);
const noServidor = layout.modo === "pacote";

// No servidor os testes automatizados não correm: partilham a pasta de dados e o
// bloqueio de instância com o Backend em execução. Correm no repositório e na CI.
const steps = noServidor
  ? [
      ["Sintaxe JavaScript", [path.join(__dirname, "check-source.js")]],
      ["Higiene (só pastas de código; não lê .env, sessões nem bases de dados)", [path.join(__dirname, "check-release-hygiene.js")]],
      ["Integridade do pacote (SHA-256)", [path.join(__dirname, "verify-sha256-manifest.js")]]
    ]
  : [
      ["Testes automatizados Node.js", ["--test"]],
      ["Sintaxe JavaScript", [path.join(__dirname, "check-source.js")]],
      ["Higiene do pacote de release", [path.join(__dirname, "check-release-hygiene.js")]]
    ];
if (noServidor) console.log("Modo servidor: testes automatizados não correm aqui (correm na CI e no repositório).");
let failed = false;
for (const [label, args] of steps) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.error || result.status !== 0) {
    failed = true;
    console.error(`[FALHOU] ${label}${result.error ? `: ${result.error.message}` : ""}`);
  } else {
    console.log(`[OK] ${label}`);
  }
}
if (failed) {
  console.error("\nPRÉ-VALIDAÇÃO: existem falhas. Não iniciar operações reais.");
  process.exitCode = 1;
} else {
  console.log("\nPRÉ-VALIDAÇÃO: aprovada. Isto não substitui testes HTTP, Android, WhatsApp, Cloudflare ou rede móvel reais.");
}
