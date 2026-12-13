# URSINHO X BOT AUTOMATION — Plataforma Node.js

Esta pasta contém a aplicação completa: WhatsApp Bot V2, API Express, comandos do dono e administradores, Tenant/Master, loja, automação telecom, Agent Android e backup opcional.

## Requisitos

- Node.js 22 ou superior (Node 24 suportado).
- Uma única instância enquanto as bases JSON forem single-writer.
- Volume persistente para data/fresh-test/ e sessions/fresh-test/.
- HTTPS público e a porta PORT atribuída pelo alojamento.

## Instalação de teste totalmente nova

Este pacote é preparado para começar sem sessões ou bases antigas. Não copies .env, sessions/ nem bases JSON de uma instalação anterior.

Na raiz do pacote, executa:

npm_config_jobs=1 YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci --no-audit --no-fund
npm run setup:fresh

O comando setup:fresh cria um .env privado, gera chaves aleatórias novas para API_KEY e ADMIN_API_KEY e prepara pastas vazias para dados e sessão WhatsApp. Não substitui um .env existente nem reutiliza sessions/principal.

Depois, edita o .env no próprio servidor: preenche OWNER e PAIRING_NUMBER para o novo proprietário/pareamento e acrescenta chaves API novas depois de revogar as antigas. Mantém AUTOMATION_ALLOW_EXECUTION=false e AUTOMATION_GROUPS_JSON={} durante todos os testes iniciais.

Para iniciar e verificar:

npm run preflight
npm run doctor
npm start

O Bot cria as bases vazias no primeiro arranque e abre uma nova sessão em sessions/fresh-test/principal/. O primeiro emparelhamento apresenta um QR/código novo. As bases da automação ficam em data/fresh-test/automation.json.

## Perfil leve para servidor limitado

Os carrosséis mantêm cartões com imagens e submenus. As imagens são miniaturas JPEG locais, preparadas na CI a partir das artes de origem, limitadas a 180 KB, carregadas no WhatsApp no máximo duas de cada vez e guardadas em cache por ligação durante seis horas. O servidor não converte vídeos, não descarrega imagens de sites e não envia os vídeos de origem.

O processamento pesado é executado apenas quando o utilizador pede a função correspondente: OCR/Tesseract só é inicializado quando um comprovativo precisa de leitura; TTS, IA, yt-dlp e FFmpeg não ficam a processar em segundo plano; downloads e conversões ficam limitados a um processo simultâneo por defeito (máximo absoluto de dois), com fila de espera limitada a dez pedidos; a limpeza e a telemetria usam intervalos controlados. Quando a fila enche, o Bot responde com indisponibilidade temporária em vez de acumular tarefas e aumentar o consumo de memória.

Estas optimizações reduzem picos, mas não garantem um valor fixo de CPU. O consumo real depende do tráfego, downloads, OCR, TTS, IA e ligação WhatsApp. Em alojamento limitado, mantém `DOWNLOAD_CONCURRENCY=1` e `DOWNLOAD_QUEUE_MAX_WAITING=10`; aumenta a concorrência apenas depois de medir CPU/RAM no servidor. É necessário medir no Wispbyte durante os testes.

## Testes e validação CI

Os testes automatizados devem correr na CI ou num checkout isolado, não na pasta de produção:

npm test
npm run check
npm run verify:checksums

No servidor, usa apenas npm run preflight e npm run doctor. O pacote achatado não inclui a suite de testes.

## Rotas principais

- /automation/health — health check básico.
- /tenant/ — Tenant Panel.
- /master/ — consola Master/Admin.
- /loja/:slug — loja pública.
- /site/ — website institucional.
- / — dashboard privado do Bot V2.
- /api/health — estado autenticado do socket WhatsApp.
- /automation/tenants/:tenantId/saude — saúde autenticada do tenant.

## Segurança

- As credenciais ficam apenas no .env privado do servidor, nunca no GitHub ou ZIP.
- API_KEY e ADMIN_API_KEY são geradas localmente e são diferentes.
- Tenant e Agent usam credenciais separadas.
- Manter AUTOMATION_ALLOW_EXECUTION=false até autorização explícita e teste supervisionado.
- A lista de destinos ausente/vazia bloqueia todas as operações.
- Usar apenas uma instância Backend sobre as bases JSON single-writer.

## Limites

A CI valida código, testes e compilação Android. Não substitui testes HTTP no Wispbyte, autenticação WhatsApp, isolamento de tenants, SIM real, menus USSD nem transferências supervisionadas. Nenhuma transferência real deve ocorrer durante a fase de instalação limpa.
