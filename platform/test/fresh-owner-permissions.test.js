"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("owner novo é reconhecido e LID legado não recebe privilégio", () => {
  const permissionPath = path.resolve(__dirname, "../src/services/permissionService.js");
  const script = [
    "const p = require(" + JSON.stringify(permissionPath) + ");",
    "const result = {",
    "  ownerNumber: p.isOwner('258847651801@s.whatsapp.net'),",
    "  ownerDevice: p.isOwner('258847651801:12@s.whatsapp.net'),",
    "  oldLid: p.isOwner('132844076699658@lid'),",
    "  stranger: p.isOwner('258800000001@s.whatsapp.net'),",
    "  explicitNewLid: p.isOwner('new-owner-lid@lid')",
    "};",
    "process.stdout.write(JSON.stringify(result));"
  ].join("\n");
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      OWNER: "258847651801",
      OWNER_LID: "new-owner-lid@lid"
    }
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    ownerNumber: true,
    ownerDevice: true,
    oldLid: false,
    stranger: false,
    explicitNewLid: true
  });
});

test("sem OWNER configurado, nenhuma identidade é dona por defeito", () => {
  const permissionPath = path.resolve(__dirname, "../src/services/permissionService.js");
  const script = [
    "const p = require(" + JSON.stringify(permissionPath) + ");",
    "process.stdout.write(String(p.isOwner('132844076699658@lid')));"
  ].join("\n");
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, OWNER: "", OWNER_LID: "" }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "false");
});
