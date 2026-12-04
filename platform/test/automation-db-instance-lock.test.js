"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const modulePath = path.resolve(__dirname, "../src/automation/database/automationDb.js");

function executarRequerimento(file, extraCode = "") {
    return spawnSync(process.execPath, ["-e", [
        "process.env.AUTOMATION_DB_FILE = " + JSON.stringify(file) + ";",
        "require(" + JSON.stringify(modulePath) + ");",
        extraCode
    ].join("\n")], {
        encoding: "utf8",
        timeout: 5000
    });
}

test("bloqueia segunda instância e liberta bloqueio quando a primeira termina", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-db-lock-active-"));
    const file = path.join(dir, "automation.json");
    const lockFile = file + ".instance.lock";
    const code = [
        "process.env.AUTOMATION_DB_FILE = " + JSON.stringify(file) + ";",
        "require(" + JSON.stringify(modulePath) + ");",
        'process.stdout.write("DB_LOCK_ACQUIRED\\n");',
        "setTimeout(() => process.exit(0), 1200);"
    ].join("\n");

    const first = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    first.stdout.on("data", chunk => { output += chunk.toString(); });
    first.stderr.on("data", chunk => { errors += chunk.toString(); });

    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Primeira instância não adquiriu o bloqueio.")), 4000);
        const check = () => {
            if (output.includes("DB_LOCK_ACQUIRED")) {
                clearTimeout(timeout);
                resolve();
            }
        };
        first.stdout.on("data", check);
        first.once("error", error => {
            clearTimeout(timeout);
            reject(error);
        });
        first.once("close", code => {
            if (!output.includes("DB_LOCK_ACQUIRED")) {
                clearTimeout(timeout);
                reject(new Error("Primeira instância terminou antes do bloqueio: " + errors + " (" + code + ")"));
            }
        });
        check();
    });

    assert.equal(fs.existsSync(lockFile), true);
    const second = executarRequerimento(file);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /AUTOMATION_DB_INSTANCE_LOCKED/);
    assert.equal(fs.existsSync(lockFile), true);

    await new Promise(resolve => first.once("close", resolve));
    assert.equal(fs.existsSync(lockFile), false);

    const third = executarRequerimento(file);
    assert.equal(third.status, 0, third.stderr);
    assert.equal(fs.existsSync(lockFile), false);
    fs.rmSync(dir, { recursive: true, force: true });
});

test("não remove automaticamente um bloqueio obsoleto", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-db-lock-stale-"));
    const file = path.join(dir, "automation.json");
    const lockFile = file + ".instance.lock";
    fs.writeFileSync(lockFile, JSON.stringify({
        pid: 2147483647,
        hostname: os.hostname(),
        token: "stale-owner",
        criadoEmMs: Date.now() - 60000
    }));

    const child = executarRequerimento(file);
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /AUTOMATION_DB_LOCK_STALE/);
    assert.equal(fs.existsSync(lockFile), true);
    assert.equal(fs.existsSync(file), false);
    fs.rmSync(dir, { recursive: true, force: true });
});
