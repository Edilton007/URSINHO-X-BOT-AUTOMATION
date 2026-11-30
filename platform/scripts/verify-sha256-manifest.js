"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const REPOSITORY_ROOT = path.resolve(__dirname, "../..");
const MANIFEST_PATH = path.join(REPOSITORY_ROOT, "SHA256SUMS.txt");

function fail(message) {
    console.error(`SHA256 MANIFEST: FALHOU — ${message}`);
    process.exitCode = 1;
}

function sha256(filePath) {
    return crypto.createHash("sha256")
        .update(fs.readFileSync(filePath))
        .digest("hex");
}

function main() {
    if (!fs.existsSync(MANIFEST_PATH)) {
        fail("SHA256SUMS.txt não existe na raiz do repositório.");
        return;
    }

    const lines = fs.readFileSync(MANIFEST_PATH, "utf8").split(/\r?\n/);
    const seen = new Set();
    const errors = [];
    let checked = 0;

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (!line.trim()) continue;

        const match = line.match(/^([a-f0-9]{64})\s+\*?\.\/(.+)$/i);
        if (!match) {
            errors.push(`linha ${index + 1}: formato inválido`);
            continue;
        }

        const expected = match[1].toLowerCase();
        const relativePath = match[2];

        if (seen.has(relativePath)) {
            errors.push(`linha ${index + 1}: caminho duplicado: ${relativePath}`);
            continue;
        }
        seen.add(relativePath);

        if (relativePath.includes("\\") ||
            path.posix.isAbsolute(relativePath) ||
            relativePath.split("/").some(part => part === ".." || part === "")) {
            errors.push(`linha ${index + 1}: caminho inseguro: ${relativePath}`);
            continue;
        }

        const absolutePath = path.resolve(REPOSITORY_ROOT, ...relativePath.split("/"));
        const relativeToRoot = path.relative(REPOSITORY_ROOT, absolutePath);
        if (!relativeToRoot || relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
            errors.push(`linha ${index + 1}: caminho fora do repositório: ${relativePath}`);
            continue;
        }

        let stat;
        try {
            stat = fs.lstatSync(absolutePath);
        } catch {
            errors.push(`linha ${index + 1}: ficheiro em falta: ${relativePath}`);
            continue;
        }
        if (!stat.isFile()) {
            errors.push(`linha ${index + 1}: não é um ficheiro regular: ${relativePath}`);
            continue;
        }

        const actual = sha256(absolutePath);
        checked += 1;
        if (actual !== expected) {
            errors.push(`linha ${index + 1}: hash divergente: ${relativePath} (esperado ${expected}, obtido ${actual})`);
        }
    }

    if (checked === 0) errors.push("o manifesto não contém ficheiros verificáveis.");

    if (errors.length) {
        for (const error of errors) console.error(` - ${error}`);
        fail(`${errors.length} problema(s); ${checked} ficheiro(s) verificado(s).`);
        return;
    }

    console.log(`SHA256 MANIFEST: aprovado — ${checked} ficheiro(s) verificado(s), sem hashes divergentes nem caminhos duplicados.`);
}

main();
