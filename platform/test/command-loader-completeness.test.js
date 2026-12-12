"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCommands } = require("../src/core/commandLoader");

test("arranque regista comandos do Bot V2, dono e administradores", () => {
  const loaded = loadCommands();

  assert.ok(loaded.commandCount >= 114, "deve carregar os módulos de comando principais");
  assert.ok(loaded.commands.size >= 274, "deve registar comandos e aliases sem os perder");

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
    assert.ok(loaded.commands.has(name), "comando obrigatório não carregado: " + name);
  }

  assert.ok((loaded.categories.owner || []).length >= 4, "categoria de comandos do dono deve estar disponível");
  assert.ok((loaded.categories.admin || []).length >= 40, "categoria de comandos de administrador deve estar disponível");
});
