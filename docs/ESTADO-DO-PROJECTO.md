# Estado do projecto e plano de continuação

Actualizado em 06/12/2026. Branch de trabalho: `work/claude-continuation`, a partir de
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

## Protocolo USSD confirmado pelo proprietário

- Consulta de saldos: `*100#`.
- Transferência de megabytes: `*162# → 7 → 2 → quantidade → destino`.
- Transferência de saldo monetário: `*100# → 11 → 4`. Os passos seguintes ainda não foram
  especificados e não são automatizados.

## O que existe

- Ledger interno por Tenant, append-only, em centavos, idempotente, com bloqueio de ficheiro.
- Reserva da carteira antes de autorizar a operação, captura só com todas as suboperações
  `CONCLUIDA`, libertação só com todas `FALHOU`, restantes casos ficam reservados.
- Crédito da carteira autenticado (Master), checkout com carteira interna e identidade verificada.
- Fila financeira de revisão: listagem, reconciliação, resolução manual (CAPTURAR, LIBERTAR,
  RECONHECER) e página mobile em `/master/financeiro.html`.
- Teste de ponta a ponta com os serviços reais
  (`platform/test/financial-manual-resolution-e2e.test.js`): resultado parcial, decisão do
  admin, reconciliação que não reabre, evidência tardia que reabre sem mexer no dinheiro,
  isolamento entre Tenants, persistência em disco.

## O que falta

1. Uniformizar o estado das revisões resolvidas. A reconciliação automática grava
   `RESOLVIDO` (com `resolucao` em texto) e a resolução manual grava `RESOLVIDA` (com
   `resolucao` em objecto). Nada depende disto hoje, mas devem ficar iguais. Exige alterar
   `operationSettlementService.js` e por isso o manifesto.
2. O texto do painel Master em `index.html` ainda diz que não há captura ou libertação manual.
3. Uma suboperação ausente da base continua a ser assinalada em cada reconciliação, mesmo
   depois de resolvida. É intencional: o registo continua em falta até haver investigação.
4. Ledger em ficheiro JSON: serve para uma só instância do Backend.
5. Passos seguintes do protocolo monetário `*100# → 11 → 4` por especificar.
6. Testes físicos no Samsung Galaxy A04e, só com autorização explícita.
