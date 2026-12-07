"use strict";

// Distingue as duas estruturas em que o código corre:
//  - "repositorio": clone do GitHub, com platform/ dentro de um repositório que tem
//    SHA256SUMS.txt e android/ na raiz.
//  - "pacote": conteúdo de platform/ achatado na raiz do servidor (Wispbyte) ou numa
//    pasta de extracção do ZIP de instalação.
// Nunca sobe acima da pasta do código no modo "pacote": o pai de um servidor é uma
// pasta alheia e não pode ser inspeccionado.

const fs = require("node:fs");
const path = require("node:path");

function detectarLayout(plataforma) {
  const pai = path.resolve(plataforma, "..");
  const ehRepositorio =
    path.basename(plataforma) === "platform" &&
    fs.existsSync(path.join(pai, "SHA256SUMS.txt")) &&
    fs.existsSync(path.join(pai, "android"));

  return ehRepositorio
    ? { modo: "repositorio", raiz: pai, plataforma }
    : { modo: "pacote", raiz: plataforma, plataforma };
}

module.exports = { detectarLayout };
