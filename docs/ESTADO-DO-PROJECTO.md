# Estado do projecto e plano de continuação

Actualizado em 12/12/2026. Branch de trabalho: `work/claude-deploy-package`, a partir de
`feat/ledger-queue-recovery-foundation`.

## Regras que não mudam

- `AUTOMATION_ALLOW_EXECUTION=false` até o proprietário autorizar testes físicos.
- Sem merge em `main`, sem deploy, sem transferências reais.
- Backend decide, Agent executa, Backend valida. Resultado incerto vai para `PENDENTE_REVISAO`.
- Paleta preto, grafite, lilás e violeta. Sem verde nem castanho.
- Cada alteração a um ficheiro listado em `SHA256SUMS.txt` actualiza o hash na mesma alteração.
  Ficheiros novos não precisam de entrada no manifesto.
- Trabalhar sempre por PR com a CI visível. Não copiar o manifesto à mão: um hash mal copiado
  parte o build. Depois de o alterar, comparar com o commit anterior (`get_commit` com
  `full_patch`) e confirmar que só mudaram as linhas pretendidas.
- O pacote para o servidor (conteúdo de `platform/` achatado) leva `SHA256SUMS-PACOTE.txt`,
  gerado por `node scripts/gerar-manifesto-pacote.js`, que recusa `.env`, sessões e bases.
  No servidor, `npm run preflight` não corre testes e não lê `.env`, sessões nem bases.

## Protocolo USSD confirmado pelo proprietário

- Consulta de saldos: `*100#` (Internet/MB, SMS, bónus, crédito; contam o saldo e os MB).
- Transferência de megabytes: `*162# → 7 → 2 → quantidade → destino`.
- Transferência de saldo monetário: `*111# → 11 → 4`, depois a entrada `VALOR NÚMERO` (valor, espaço,
  número com ou sem 258; ex.: `10 857745014`). Máximo diário 20.000,00. Os textos dos ecrãs ainda não
  foram observados e não é automatizada.

## O que existe

- Ledger interno por Tenant, append-only, em centavos, idempotente, com bloqueio de ficheiro.
- Reserva da carteira antes de autorizar a operação, captura só com todas as suboperações
  `CONCLUIDA`, libertação só com todas `FALHOU`, restantes casos ficam reservados.
- Crédito da carteira autenticado (Master), checkout com carteira interna e identidade verificada.
- Fila financeira de revisão: listagem, reconciliação, resolução manual (CAPTURAR, LIBERTAR,
  RECONHECER) e página mobile em `/master/financeiro.html`; o painel Master também apresenta as três decisões com motivo obrigatório e validação do Backend.
- Teste de ponta a ponta com os serviços reais
  (`platform/test/financial-manual-resolution-e2e.test.js`): resultado parcial, decisão do
  admin, reconciliação que não reabre, evidência tardia que reabre sem mexer no dinheiro,
  isolamento entre Tenants, persistência em disco.
- Scripts de higiene, preflight e integridade que funcionam no repositório e no pacote achatado.

## Validação técnica mais recente

- PR #12, branch `work/claude-deploy-package`.
- CI #732 concluída com sucesso: [execução e artefactos](https://github.com/Edilton007/URSINHO-X-BOT-AUTOMATION/actions/runs/48973347904).
- Auditoria npm: 0 vulnerabilidades; `protobufjs` actualizado para 7.6.6.
- Testes Node.js: 244/244; sintaxe JavaScript: 259/259.
- Manifesto do repositório: 399/399; pacote Wispbyte: 334/334 após extracção e preflight.
- Android Agent e Tenant: testes Kotlin e compilação dos APKs aprovados.
- ZIP de instalação gerado pela CI, com ficheiros ocultos necessários e sem dados operacionais.

## O que falta

1. Uniformizar o estado das revisões resolvidas. A reconciliação automática grava
   `RESOLVIDO` (com `resolucao` em texto) e a resolução manual grava `RESOLVIDA` (com
   `resolucao` em objecto). Não afecta os fluxos actuais de listagem/liquidação, mas é
   uma limpeza de consistência pendente; não alterar `operationSettlementService.js`
   sem autorização explícita.
2. Uma suboperação ausente da base continua a ser assinalada em cada reconciliação,
   mesmo depois de resolvida. É intencional: o registo continua em falta até haver investigação.
3. Ledger em ficheiro JSON: serve para uma só instância do Backend.
4. Textos dos ecrãs da transferência monetária `*111# → 11 → 4` por observar num ensaio
   supervisionado; a transferência monetária não está automatizada.
5. Testes físicos no Samsung Galaxy A04e e SIMs Vodacom, só com autorização explícita.
6. Instalação real no Wispbyte ainda não executada nesta sessão. Antes dela, é obrigatório
   fazer backup de código, `.env`, sessões, bases e logs existentes e confirmar os caminhos persistentes.
