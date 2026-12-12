"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("Master financial review panel exposes guarded manual decisions", () => {
  const file = path.join(__dirname, "../master-admin/index.html");
  const html = fs.readFileSync(file, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1, "expected one inline application script");
  assert.doesNotThrow(() => new vm.Script(scripts[0][1]), "inline Master script must parse");

  for (const decision of ["CAPTURAR", "LIBERTAR", "RECONHECER"]) {
    assert.ok(html.includes("data-financial-resolve"), "manual decision control must exist");
    assert.ok(html.includes("'" + decision + "'"), "decision " + decision + " must be available");
  }
  assert.ok(
    html.includes("/admin/financial-reviews/'+encodeURIComponent(tenantId)+'/'+encodeURIComponent(financialOperationId)+'/resolve"),
    "manual decisions must call the protected Backend route"
  );
  assert.ok(html.includes("motivo.trim().length<10"), "UI must enforce the minimum decision reason");
});
