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
  parte o build.

## Protocolo USSD confirmado pelo proprietário

- Transferência de megabytes: `*162# → 7 → 2 → quantidade → destino`.
- Transferência de saldo monetário: `*100# → 11 → 4`. Os passos seguintes ainda não foram especificados.

## O que existe

- Ledger interno por Tenant, append-only, em centavos, idempotente, com bloqueio de ficheiro.
- Reserva da carteira antes de autorizar a operação, captura só com todas as suboperações
  `CONCLUIDA`, libertação só com todas `FALHOU`, restantes casos ficam reservados.
- Crédito da carteira autenticado (Master), checkout com carteira interna e identidade verificada.
- Fila financeira de revisão: listagem, reconciliação, resolução manual (CAPTURAR, LIBERTAR,
  RECONHECER) e página mobile em `/master/financeiro.html`.

## O que falta

1. Teste de ponta a ponta com o `operationService` real: pedido financiado, uma parte falha,
   resolução manual, reconciliação sem reabrir o caso.
2. O caminho `SUBOPERACAO_AUSENTE` gerado directamente pelo `operationService` pode reabrir um
   caso já resolvido.
3. O texto do painel Master em `index.html` ainda diz que não há captura ou libertação manual.
4. Ledger em ficheiro JSON: serve para uma só instância do Backend.
5. Passos seguintes do protocolo monetário `*100# → 11 → 4` por especificar.
6. Testes físicos no Samsung Galaxy A04e, só com autorização explícita.
