"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("menu principal mantém cartões com arte e submenus de dono/admin", async (t) => {
  const mediaPath = require.resolve("../src/services/mediaService");
  const commandPath = require.resolve("../src/commands/main/menu");
  const previousMedia = require.cache[mediaPath];
  const previousCommand = require.cache[commandPath];
  let captured = null;

  require.cache[mediaPath] = {
    id: mediaPath,
    filename: mediaPath,
    loaded: true,
    exports: {
      sendMenuCarousel: async (_sock, _chat, options) => { captured = options; },
      sendMenuNative: async () => {},
      sendMenuMedia: async () => {}
    }
  };
  delete require.cache[commandPath];

  t.after(() => {
    delete require.cache[commandPath];
    if (previousCommand) require.cache[commandPath] = previousCommand;
    delete require.cache[mediaPath];
    if (previousMedia) require.cache[mediaPath] = previousMedia;
  });

  const command = require("../src/commands/main/menu");
  await command.run({}, {}, { prefix: ".", chat: "test@g.us", args: [] });

  assert.ok(captured);
  assert.equal(captured.cards.length, 8);
  for (const card of captured.cards) {
    assert.ok(card.mediaType, "cada cartão deve apontar para uma miniatura de imagem");
    assert.ok(Array.isArray(card.buttons) && card.buttons.length > 0, "cada cartão deve ter submenu");
    assert.ok(card.buttons.some((button) => button.params?.id), "cada cartão deve abrir um comando");
  }

  const submenuIds = captured.cards.map((card) => card.buttons.find((button) => button.params?.id)?.params.id);
  assert.ok(submenuIds.includes(".menudono"));
  assert.ok(submenuIds.includes(".menuadmin"));
  assert.ok(submenuIds.includes(".menuvendas"));
});

test("configuração aceita nome, prefixo e proprietário definidos no .env", () => {
  const configPath = path.resolve(__dirname, "../src/config/bot.js");
  const script = [
    "const c = require(" + JSON.stringify(configPath) + ");",
    "process.stdout.write(JSON.stringify({name:c.BOT_NAME,prefix:c.PREFIX,owner:c.OWNER_NUMBER}));"
  ].join("\n");
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, BOT_NAME: "URSINHO X BOT V2 TEST", PREFIX: "!", OWNER: "258800000000" }
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    name: "URSINHO X BOT V2 TEST",
    prefix: "!",
    owner: "258800000000"
  });
});
