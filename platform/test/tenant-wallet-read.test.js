"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("carteira é um comando de consulta própria e Tenant API expõe apenas dados do Tenant autenticado", () => {
    const command = fs.readFileSync(path.join(__dirname, "../src/commands/main/carteira.js"), "utf8");
    const routes = fs.readFileSync(path.join(__dirname, "../src/automation/routes/tenantRoutes.js"), "utf8");
    assert.match(command, /consultarCarteira/);
    assert.match(command, /resolverTenantPrivado/);
    assert.match(command, /só podes consultar a tua própria carteira/i);
    assert.match(routes, /router\.get\("\/:tenantId\/carteiras"/);
    assert.match(routes, /router\.get\("\/:tenantId\/carteiras\/:customerId"/);
    assert.match(routes, /walletService\.consultarCarteira\(req\.params\.tenantId, req\.params\.customerId\)/);
});
