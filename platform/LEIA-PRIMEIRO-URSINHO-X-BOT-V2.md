# URSINHO X BOT AUTOMATION 2.1.1 — LEIA PRIMEIRO

Este pacote é um **candidato de validação controlada**, não uma autorização de produção. Integra WhatsApp Bot V2, Backend Telecom, Tenant Panel, Master/Admin, Loja Pública, Android Agent, Tenant App, monitorização e backup Cloudflare opcional.

## Estado de segurança

- `AUTOMATION_ALLOW_EXECUTION=false` permanece obrigatório.
- O pacote não contém `.env` privado, sessão Baileys, bases JSON operacionais, `node_modules` nem APKs.
- Antes de actualizar o servidor, guardar uma cópia privada do código actual, `.env`, `sessions/`, bases, backups e logs.
- Preservar os caminhos existentes das bases. Os defaults seguem o layout histórico em `src/database/` e `src/automation/database/`.
- Não apagar nem recriar `sessions/principal/`; é a autenticação WhatsApp existente.

## Requisitos e arranque

- Node.js 22 ou superior; Node 24 é suportado.
- A pasta de trabalho do serviço é a raiz deste pacote, com `package.json` e `src/` directamente nela.
- Ponto de entrada: `src/index.js`.
- Comando: `npm start`.
- O servidor usa `PORT` do host, depois `API_PORT`, e faz bind em `0.0.0.0`.
- Health básico: `/automation/health` através de HTTPS público.
- Executar uma única instância; as bases operacionais JSON são single-writer.

## Instalação no Wispbyte

1. Fazer backup privado de todo o estado actual antes de substituir código.
2. Extrair o conteúdo do ZIP directamente na pasta de trabalho da aplicação; não criar uma pasta extra `platform/`.
3. Preservar o `.env` existente e confirmar os caminhos de `BOT_DB_FILE`, `SALES_DB_FILE`, `AUTOMATION_ORDERS_FILE`, `AUTOMATION_DB_FILE` e `BAILEYS_SESSION_DIR`.
4. Não substituir bases nem sessão por ficheiros vazios. Não apagar `sessions/principal/`.
5. Na raiz extraída, executar:

```bash
YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci
npm run preflight
npm run doctor
npm start
```

6. Confirmar a porta atribuída pelo painel, HTTPS e armazenamento persistente.

O `preflight` do pacote verifica sintaxe JavaScript, higiene e o manifesto SHA-256. No layout achatado do servidor, não executa testes automatizados. **Não executar `npm test` na pasta de produção**; os testes correm na CI/checkout isolado. A instalação normal não descarrega automaticamente o yt-dlp.

## Validação técnica efectuada

A CI da PR #12 executou com sucesso:

- Auditoria de dependências: 0 vulnerabilidades.
- Testes Node.js: 244/244 aprovados.
- Sintaxe JavaScript: 259/259 ficheiros aprovados.
- Manifesto do repositório: 399/399 ficheiros aprovados.
- Manifesto do pacote: 334/334 ficheiros aprovados depois de extrair o ZIP.
- Android Agent e Tenant: testes Kotlin e compilação dos dois APKs aprovados.

Isto valida código, pacote e compilação. Não substitui testes HTTP no host, sessão WhatsApp real, telemetria Android, SIM Vodacom, menus USSD ou transferências supervisionadas.

## Bases e sessão preservadas

Defaults do `.env.example`:

- `src/database/db.json` (Bot);
- `src/database/sales.json` (vendas);
- `src/database/automationOrders.json` (ponte Bot→Backend);
- `src/automation/database/automation.json` (tenants, licenças, dispositivos, SIMs e operações);
- `sessions/principal/` (WhatsApp Baileys).

Se o `.env` actual apontar para outros caminhos, preservar esses valores e confirmar onde estão os dados reais antes de iniciar.

## Segurança e limitações conhecidas

- Manter `AUTOMATION_ALLOW_EXECUTION=false` durante instalação e validação.
- Uma única instância Backend enquanto o armazenamento for JSON single-writer.
- A transferência monetária `*111# → 11 → 4` não está automatizada; os textos dos ecrãs ainda precisam de observação supervisionada.
- Nenhuma transferência real foi executada nesta validação.
- A primeira validação física no Android e com SIM Vodacom ainda depende de ensaio supervisionado e autorização explícita.

Leia [README.md](README.md) e [docs/PORTABILIDADE-E-INSTALACAO.md](docs/PORTABILIDADE-E-INSTALACAO.md) antes de instalar.
