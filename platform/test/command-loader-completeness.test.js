"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("arranque regista comandos do Bot V2, dono e administradores", () => {
  const projectRoot = path.resolve(__dirname, "..");
  const loaderPath = path.join(projectRoot, "src/core/commandLoader.js");
  const script = [
    "const { loadCommands } = require(" + JSON.stringify(loaderPath) + ");",
    "const loaded = loadCommands();",
    "const snapshot = { commandCount: loaded.commandCount, size: loaded.commands.size, names: [...loaded.commands.keys()], categories: Object.fromEntries(Object.entries(loaded.categories).map(([key, value]) => [key, value.length])) };",
    "process.stdout.write('\\n__URSINHO_COMMANDS__' + JSON.stringify(snapshot) + '\\n', () => process.exit(0));"
  ].join("\n");

  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 45000,
    maxBuffer: 8 * 1024 * 1024
  });

  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const match = result.stdout.match(/__URSINHO_COMMANDS__(\{[^\n]+\})/);
  assert.ok(match, "o carregador deve devolver o registo de comandos");
  const loaded = JSON.parse(match[1]);

  assert.ok(loaded.commandCount >= 114, "deve carregar os módulos de comando principais");
  assert.ok(loaded.size >= 274, "deve registar comandos e aliases sem os perder");

  for (const name of [
    "menu",
    "menuadmin",
    "menudono",
    "menudownload",
    "menuia",
    "menuseguranca",
    "menuvendas",
    "setprefix",
    "ensinar",
    "fonte"
  ]) {
    assert.ok(loaded.names.includes(name), "comando obrigatório não carregado: " + name);
  }

  const ownerCount = loaded.categories.owner || 0;
  const adminCount = Object.entries(loaded.categories)
    .filter(([category]) => category === "admin" || category.startsWith("admin-"))
    .reduce((total, [, count]) => total + count, 0);

  assert.ok(ownerCount >= 17, "todos os comandos do dono devem estar disponíveis");
  assert.ok(adminCount >= 51, "todas as categorias de comandos administrativos devem estar disponíveis");

  const loaderPath = path.join(projectRoot, "src/core/commandLoader.js");
  const permissionCheck = [
    "const { loadCommands } = require(" + JSON.stringify(loaderPath) + ");",
    "const loaded = loadCommands();",
    "const adminCommands = [...loaded.commands.values()].filter(command => command.__filePath);",
    "process.stdout.write(String(loaded.commands.get('listaauto')?.permission || 'missing'));"
  ].join("\\n");
  const permissionResult = spawnSync(process.execPath, ["-e", permissionCheck], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 45000,
    maxBuffer: 8 * 1024 * 1024
  });
  assert.equal(permissionResult.status, 0, permissionResult.stderr || permissionResult.stdout);
  assert.match(permissionResult.stdout, /admin/);
});
