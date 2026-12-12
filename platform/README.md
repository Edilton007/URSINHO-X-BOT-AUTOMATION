# URSINHO X BOT AUTOMATION — Plataforma Node.js

Este diretório contém o processo central Node.js: WhatsApp Bot V2, API Express, autenticação, bases JSON, automação telecom, Tenant/Master APIs, storefront, alertas e backup opcional.

## Requisitos

- Node.js 22 ou superior (Node 24 é suportado e usado no servidor Wispbyte actual).
- Volume persistente para as bases reais (por padrão, `src/database/` e `src/automation/database/`) e `sessions/`.
- Uma única instância: o armazenamento operacional JSON é single-writer.
- HTTPS público no alojamento.

## Instalação no servidor (Wispbyte ou equivalente)

Extrair o conteúdo deste pacote directamente na pasta de trabalho da aplicação. Não deixar uma pasta adicional `platform/` dentro da pasta de trabalho.

```bash
YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci
npm run preflight
npm run doctor
npm start
```

O `preflight` no pacote achatado valida sintaxe, higiene e o manifesto `SHA256SUMS-PACOTE.txt`; não executa a suite de testes. **Não executar `npm test` no servidor activo.** Os testes automatizados correm na CI e num ambiente de desenvolvimento isolado; alguns testes usam a base JSON padrão quando não lhes é fornecida uma pasta temporária.

O `YOUTUBE_DL_SKIP_DOWNLOAD=true` evita que a instalação dependa de um pedido à API de releases do GitHub. O pacote yt-dlp pode ser preparado separadamente com `npm run setup:media`, quando houver conectividade. Em alojamento gerido, respeitar o `PORT` atribuído pelo painel; `API_PORT` é fallback. A API faz bind em `0.0.0.0`.

Antes de actualizar, guardar uma cópia privada do código actual, `.env`, `sessions/`, bases JSON e logs. Preservar os caminhos existentes das bases e a sessão `sessions/principal/`; nunca substituir dados reais por ficheiros vazios do pacote.

## Verificação em CI ou checkout isolado

Executar num clone/ambiente separado, nunca na pasta de produção que contém dados reais:

```bash
YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci
npm audit --audit-level=moderate
npm test
npm run check
npm run verify:checksums
```

A CI da PR #12 validou 244/244 testes Node.js, auditoria sem vulnerabilidades, 259/259 ficheiros JavaScript e 399 entradas do manifesto do repositório. O pacote Wispbyte publicado pela CI inclui um manifesto próprio de 334 ficheiros e passou o preflight depois de extraído.

## Rotas principais

- `/automation/health` — health check básico.
- `/tenant/` — Tenant Panel.
- `/tenant/loja.html` — gestão da loja do tenant.
- `/master/` — consola Master/Admin.
- `/loja/:slug` — loja pública.
- `/site/` — website institucional público; contacto de WhatsApp é opcional via `PUBLIC_CONTACT_NUMBER`.
- `/` — dashboard privado do Bot V2 (pede `API_KEY` na própria interface).
- `/api/health` — estado autenticado do socket WhatsApp; requer o cabeçalho `x-api-key` e devolve `socketConnected`.
- `/automation/tenants/:tenantId/saude` — saúde autenticada do tenant.
- `/automation/tenants/:tenantId/whatsapp/orders` — pedidos WhatsApp dos grupos associados ao Tenant autenticado.
- `POST /automation/tenants/:tenantId/whatsapp/orders/:orderId/payment-review` — aprovação/rejeição manual de comprovativo pelo Tenant autenticado; exige decisão e justificação. A confirmação requer verificação externa do recebimento, não apenas OCR.
- `/admin/tenants/:tenantId/auditoria` — auditoria autenticada por Admin.

## Variáveis essenciais

Copiar `.env.example` para `.env` apenas no servidor privado. Configurar `OWNER`, `API_KEY`, `ADMIN_API_KEY`, `PAIRING_NUMBER` quando necessário e os caminhos persistentes das bases. Usar chaves fortes e distintas. Manter `AUTOMATION_ALLOW_EXECUTION=false`. Nunca colocar `.env` no Git, no ZIP público ou em capturas de ecrã.

## Portabilidade entre fornecedores

Consulte [PORTABILIDADE-E-INSTALACAO.md](docs/PORTABILIDADE-E-INSTALACAO.md). O backend pode correr em Node nativo ou, opcionalmente, Docker Compose. Wispbyte não é uma dependência. Para criar cópia local das bases, configuração privada e sessão Baileys fora da pasta da aplicação, execute `npm run backup:portable` com o serviço parado ou numa janela controlada. O resultado pode conter segredos: mantenha-o privado e cifrado. O armazenamento actual continua single-writer; não executar mais de uma instância.

## Backup Cloudflare KV

O backup é opcional e não substitui uma cópia independente testada. Consulte [PORTABILIDADE-E-INSTALACAO.md](docs/PORTABILIDADE-E-INSTALACAO.md) para as regras de backup e restauro. Nunca guardar Account ID, API Token ou chave AES no Git ou neste pacote.

- `npm run backup:now` — snapshot manual.
- `npm run backup:list` — listar snapshots disponíveis.
- `npm run restore:stage -- <SNAPSHOT_ID>` — descarregar e validar em staging, sem substituir produção.

## Segurança e operação

- Tenant e Agent têm chaves separadas; são armazenadas como hash, e os serviços devolvem snapshots sem hashes.
- O Agent só autentica se o seu ID for exactamente o dispositivo actualmente associado ao Tenant.
- A execução telecom exige uma allowlist explícita de destinos; lista ausente/vazia bloqueia todos.
- Admin usa `ADMIN_API_KEY` separada.
- Claim tokens internos não são devolvidos ao Tenant Panel.
- Saúde do Agent considera offline após 120 segundos; cada SIM é avaliado individualmente.
- Alertas usam o JID privado do proprietário (`OWNER_NUMBER` ou `OWNER`), nunca grupos.
- Execução telecom continua desligada até validação do servidor, Android, SIM, evidências e autorização da operadora.
