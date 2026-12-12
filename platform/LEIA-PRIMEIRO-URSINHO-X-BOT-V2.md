# URSINHO X BOT AUTOMATION 2.1.1 — LEIA PRIMEIRO

Este pacote é a instalação limpa para testar o projecto completo. Mantém os comandos principais, do dono e dos administradores, os painéis, a loja, a automação telecom, o Agent e a Tenant App. Não contém sessões nem bases antigas.

## Antes de começar

- Não copies um .env antigo.
- Não copies a pasta sessions/ antiga.
- Não copies bases JSON antigas.
- Revoga e gera novas chaves das APIs que foram partilhadas anteriormente. Não coloques chaves no GitHub nem no ZIP.
- O pacote mantém AUTOMATION_ALLOW_EXECUTION=false.

## Requisitos

- Node.js 22 ou superior (Node 24 suportado).
- Extrair o conteúdo do ZIP directamente na pasta de trabalho da aplicação.
- Executar uma única instância Backend.
- Usar a variável PORT fornecida pelo Wispbyte; API_PORT fica como fallback.

## Criar a instalação nova

Na raiz do pacote, executa:

npm_config_jobs=1 YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci --no-audit --no-fund
npm run setup:fresh

O comando cria um .env privado, com permissões restritas; API_KEY e ADMIN_API_KEY aleatórias e diferentes; bases novas sob data/fresh-test/; sessão WhatsApp nova sob sessions/fresh-test/principal/; e pastas vazias de downloads e temporários.

Se .env já existir, o setup não o substitui. Se as pastas fresh-test já tiverem dados, o setup pára para evitar reaproveitar estado antigo.

Depois edita o .env no Wispbyte, em privado:

1. Preenche OWNER e PAIRING_NUMBER.
2. Acrescenta somente chaves API novas (Gemini, Groq, OpenRouter, Tavily, Yoinku ou outras que decidires usar).
3. Confirma BOT_NAME=URSINHO X BOT V2 e PREFIX=.
4. Mantém AUTOMATION_ALLOW_EXECUTION=false e AUTOMATION_GROUPS_JSON={} .

## Arranque

npm run preflight
npm run doctor
npm start

O primeiro arranque cria bases vazias e pede um novo QR/código WhatsApp. Não será reutilizada a sessão antiga.

## Carrosséis com imagens e submenus

Os cartões continuam interactivos. A CI cria miniaturas JPEG leves a partir das artes de origem; o servidor recebe apenas JPEGs, não os vídeos. As imagens são carregadas no máximo duas de cada vez e ficam em cache por socket. Cada botão mantém o comando de submenu correspondente (Dono, Admin, Vendas, IA, Downloads, Jogos, Segurança e Sistema).

## Perfil de baixa carga

- Sem conversão de vídeo no servidor para mostrar menus.
- Sem downloads remotos de imagens em cada pedido.
- OCR, TTS, IA, yt-dlp e FFmpeg só trabalham quando a respectiva função é chamada.
- Downloads simultâneos limitados a um.
- Os testes automatizados correm na CI, não dentro da pasta de produção.

As optimizações reduzem picos, mas não garantem CPU abaixo de 35% em qualquer carga. Mede o processo no painel Wispbyte durante testes reais, sobretudo OCR, áudio e downloads.

## Validação automática

Na CI são executados os testes Node.js, auditoria npm, verificação de sintaxe, hashes e compilação dos APKs Agent e Tenant. No servidor executa apenas preflight e doctor.

## Limites de segurança e testes

- Uma única instância Backend sobre as bases JSON.
- Nenhum grupo fica associado automaticamente à Automation.
- Nenhuma transferência real é permitida nesta fase.
- O fluxo monetário *111# → 11 → 4 ainda exige observação supervisionada dos ecrãs.
- Instalação e health check não comprovam a sessão WhatsApp, o SIM nem o USSD. Estes precisam de testes próprios.

Consulta README.md e docs/PORTABILIDADE-E-INSTALACAO.md antes de instalar.
