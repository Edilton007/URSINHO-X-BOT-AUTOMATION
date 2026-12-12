"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveMenuMedia } = require("../src/services/menuMedia");

test("menu media prefere a miniatura JPEG pequena ao vídeo", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-menu-media-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  fs.writeFileSync(path.join(directory, "principal.mp4"), Buffer.from("video-placeholder"));
  fs.writeFileSync(path.join(directory, "principal.jpg"), Buffer.from("jpeg-placeholder"));

  const preferred = resolveMenuMedia("principal", directory);
  assert.equal(preferred.kind, "image");
  assert.equal(preferred.path, path.join(directory, "principal.jpg"));

  fs.unlinkSync(path.join(directory, "principal.jpg"));
  const fallback = resolveMenuMedia("principal", directory);
  assert.equal(fallback.kind, "video");
  assert.equal(fallback.path, path.join(directory, "principal.mp4"));
});

test("tipo de menu desconhecido usa o cartão principal", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ursinho-menu-default-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "principal.jpg"), Buffer.from("jpeg-placeholder"));
  const media = resolveMenuMedia("tipo-inexistente", directory);
  assert.equal(media.kind, "image");
  assert.equal(path.basename(media.path), "principal.jpg");
});
