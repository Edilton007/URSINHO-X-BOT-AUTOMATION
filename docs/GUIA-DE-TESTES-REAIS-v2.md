# URSINHO X BOT AUTOMATION — Guia de testes reais integrados

**Âmbito:** candidato actual da branch `feat/ledger-queue-recovery-foundation`. Este guia não declara a plataforma pronta para produção. Serve para executar a validação controlada depois de instalar o Backend e os APKs no ambiente de teste.

## 1. Estado técnico verificado

- Backend: testes de plataforma **211/211 aprovados** na CI #699 (0 falhas).
- Dependências de produção: auditoria aprovada na CI #699.
- Verificação de código e manifesto SHA-256: aprovados na CI #699.
- Android Agent/Tenant: CI #699 concluiu com sucesso os testes Kotlin, compilação dos dois APKs e publicação de `URSINHO-X-APKs-DEBUG-TESTE`. [CI #699 e artefactos](https://github.com/Edilton007/URSINHO-X-BOT-AUTOMATION/actions/runs/47322214495). Este é o artefacto mais recente e corresponde ao último commit da branch.
- Ledger: cada mutação adquire bloqueio exclusivo do ficheiro, recarrega o último estado persistido e grava por substituição atómica. Dois processos concorrentes foram incluídos nos testes.
- `automationDb` continua a usar JSON sem transacções distribuídas. O ficheiro `automation.json.instance.lock` agora impede uma segunda instância de abrir a mesma base. Executar **uma única instância Backend** sobre o volume persistente; não activar réplicas horizontais nem rolling deployment concorrente.
- Execução USSD: `AUTOMATION_ALLOW_EXECUTION=false` permanece como padrão. Não foi feita chamada USSD real nem transferência real nesta validação de código.

## 1.1. Build aprovado para esta versão

- Commit: `ce47877842d27c1ec71ddce9b54f288562fd20d8`.
- CI: #699, concluída com sucesso.
- Testes Backend: 211/211 aprovados.
- APKs debug Agent/Tenant: compilados e publicados em `URSINHO-X-APKs-DEBUG-TESTE`.
- Descarregar o artefacto pela página [CI #699](https://github.com/Edilton007/URSINHO-X-BOT-AUTOMATION/actions/runs/47322214495), secção Artifacts. Não usar APK de execuções anteriores.

### Bloqueios da base operacional

- `automation.json.instance.lock` é criado durante a vida do Backend e removido no encerramento normal. Uma segunda instância sobre o mesmo ficheiro recebe `AUTOMATION_DB_INSTANCE_LOCKED` e deve permanecer parada.
- O ledger usa um lock adicional com sufixo `.lock` em cada mutação. Bloqueios de escrita obsoletos ou ilegíveis falham fechados.
- Depois de um encerramento abrupto, **não apagues o lock automaticamente**. Primeiro confirma que não existe processo Node a usar esse caminho (PID e argumentos no painel do servidor). Só remove o ficheiro exacto quando o PID/instância já não existir e não houver outro processo a usar o volume. Se não for possível validar o proprietário, não apagues; solicita verificação do operador do servidor.
- Nunca apagues `automation.json`, `ledger.json`, backups ou locks para tentar resolver um arranque bloqueado. Faz cópia de segurança primeiro e investiga o proprietário do lock.

## 2. Pré-condições antes de instalar

1. Criar uma cópia de segurança privada do estado actual do Wispbyte: código, `.env`, bases JSON, `sessions/`, dados e logs. Não apagar a sessão Baileys.
2. Confirmar que o serviço usa armazenamento persistente e que `AUTOMATION_DB_FILE` e `AUTOMATION_LEDGER_FILE` apontam para esse volume. Guardar também `BOT_DB_FILE`, `SALES_DB_FILE` e `AUTOMATION_ORDERS_FILE` nos caminhos já usados pelo Bot V2.
3. Confirmar uma única instância Node. O lock do ledger protege o ficheiro financeiro partilhado; não transforma a restante base JSON numa base multi-réplica.
4. Confirmar Node compatível com `engines.node` e instalar a partir de `platform/` com `npm ci`.
5. Executar `npm test`, `npm run check` e `npm run verify:checksums`.
6. Confirmar porta, domínio HTTPS, health endpoint e chaves separadas para Admin, Tenant e Device. Não reutilizar a mesma chave.
7. Instalar apenas os APKs publicados pela CI correspondente ao commit que foi verificado.

## 3. Verificações sem movimento de saldo

| Ordem | Verificação | Critério de aprovação |
|---|---|---|
| 1 | Backend `/automation/health` | HTTP 200 e serviço identificado correctamente |
| 2 | Master sem chave / chave inválida | acesso negado |
| 3 | Master com chave Admin | overview, tenants e revisão financeira carregam |
| 4 | Tenant A consulta os seus dados | resposta apenas com Tenant A |
| 5 | Tenant A tenta consultar Tenant B | acesso negado |
| 6 | Device com chave própria | autentica apenas o Device associado |
| 7 | WhatsApp/Baileys | sessão existente continua ligada; grupos associados ao Tenant correcto |
| 8 | Agent | permissões, acessibilidade, serviço foreground, HTTPS e telemetria visíveis |
| 9 | SIMs | slot físico, `subscriptionId`, `simId` e operadora correspondem; Movitel é rejeitada como SIM Vodacom |

Não avançar quando a identificação física do SIM não corresponder exactamente à tarefa recebida do Backend.

## 4. Carteira e pagamentos

1. Criar ou associar um cliente através do grupo WhatsApp autorizado do Tenant.
2. No Master, escolher o Tenant e o `customerId` interno correcto.
3. Confirmar manualmente o recebimento real no histórico da conta M-Pesa/e-Mola/mKesh/banco.
4. Creditar a carteira com o valor exacto em MT, referência original e motivo da verificação.
5. Repetir a mesma referência: o saldo não pode aumentar novamente.
6. Reutilizar a referência com valor ou cliente diferente: deve ser recusado como conflito.
7. Tentar consultar a carteira do mesmo cliente através de outro Tenant: deve ser recusado.
8. No checkout, fornecer o código de ligação gerado no WhatsApp privado. Código inválido, expirado, de outro Tenant ou consumido por outro pedido deve ser recusado.

O comprovativo carregado pelo cliente, OCR, nome ou telefone isolados não confirmam um pagamento. A integração automática às APIs/notificações M-Pesa/e-Mola ainda não está concluída; o crédito continua manual após verificação externa.

## 5. USSD Vodacom — ordem controlada

### 5.1 Consulta de saldo

- Código: `*100#`.
- Registar o texto completo mostrado pelo operador e confirmar que os dados, SMS, bónus, crédito e Jackpot não são confundidos entre si.
- Se surgir a promoção, o Agent só pode escolher uma opção quando o rótulo visível disser explicitamente cancelar/recusar. Não escolhe apenas pelo número.
- Depois do cancelamento, só fecha um diálogo se a mensagem for classificada como informativa e existir um controlo clicável cujo rótulo seja exactamente `OK`.
- Se a opção ou a mensagem não forem inequívocas, interromper e deixar para revisão manual.

### 5.2 Transferência de Internet

Protocolo confirmado para esta versão:

`*162# → 7 → 2 → quantidade em MB → número de destino`

- Primeiro teste: **100 MB**, o mínimo permitido.
- Destino: número Vodacom 84/85 validado.
- A cada passo, o texto do menu tem de corresponder à opção, quantidade ou destino esperado.
- A confirmação final só pode ser enviada se o ecrã mostrar explicitamente a quantidade e o número de destino da tarefa, além da opção de confirmação esperada.
- Recolher saldo antes e depois. O Backend deve validar a diferença, o Tenant, Device, SIM/slot/subscriptionId, destino, quantidade e evidência.
- Não considerar SMS, mensagem de sucesso ou botão OK como prova única de transferência.

### 5.3 Transferência de saldo monetário

Código e menu confirmados pelo proprietário: `*111# → 11 → 4`. Depois da opção 4 a rede pede uma única entrada com o valor, um espaço e o número de destino, com ou sem `258`: `10 857745014` ou `10 258857745014`. A operadora indica um máximo de 20.000,00 por dia.

A consulta de saldos continua a ser `*100#` (Internet/MB, SMS, bónus e crédito); para este projecto contam o saldo e os MB.

**Os textos dos ecrãs desta transferência ainda não foram observados e esta versão não deve executar transferência monetária automaticamente.** O código só tem validados o código `*111#`, as opções 11 e 4 e o formato da entrada.

## 6. Falhas obrigatórias a testar

- Saldo antes indisponível ou ambíguo: não iniciar a transferência.
- SIM removido, trocado ou subscriptionId diferente: bloquear.
- Operadora diferente de Vodacom: bloquear.
- Menu USSD desconhecido, confirmação com custo ou compra: não responder automaticamente.
- Timeout, app fechado, rede perdida ou resposta não recebida: não repetir a operação; manter `PENDENTE_REVISAO`.
- Pedido repetido com a mesma chave: devolver o estado anterior sem criar nova operação.
- Duas tarefas financeiras concorrentes no mesmo saldo: a reserva deve impedir saldo negativo.
- Reiniciar o Backend após um depósito/reserva: o ledger deve recuperar saldo, movimentos e estado da reserva.
- Dois processos de ledger concorrentes: não podem perder movimentos; um lock obsoleto deve falhar fechado e exigir verificação antes de ser removido.
- Falha na entrega do resultado ao Backend: não declarar sucesso localmente nem repetir USSD.

## 7. Activação do primeiro teste real

Só depois de todas as verificações sem saldo estarem aprovadas, da instalação dos APKs correctos e de existir cópia de segurança:

1. Confirmar que apenas um SIM Vodacom de teste está seleccionado e que o operador confirma a linha e a quota.
2. Confirmar que o Backend está online, o Agent autenticado e o claim da tarefa pertence ao Tenant/Device/SIM correcto.
3. No ambiente privado do Backend, configurar `AUTOMATION_ALLOWED_DESTINATIONS` com **um único número local Vodacom 84/85 de teste**, em dígitos, sem números de clientes; a lista ausente ou vazia bloqueia todas as tarefas. Depois activar `AUTOMATION_ALLOW_EXECUTION=true` apenas para uma operação aprovada e supervisionada.
4. Executar uma transferência inicial de 100 MB. Acompanhar o ecrã USSD e os logs do Agent.
5. Confirmar no Backend o saldo antes/depois e o estado final da operação.
6. Repor imediatamente `AUTOMATION_ALLOW_EXECUTION=false` depois do teste inicial, até a evidência e a recuperação estarem revistas.

Se existir qualquer ambiguidade, falha ou diferença inesperada, parar, manter a reserva para revisão e não repetir a transferência.

## 8. Critério para considerar a validação real concluída

A validação só fica aprovada quando existem evidências registadas para: API/HTTPS, isolamento Tenant, Bot/WhatsApp, Master, Loja/checkout, carteira/pagamento, instalação Agent/Tenant, SIM1 e SIM2, consulta `*100#`, transferência de 100 MB, reconciliação do saldo, recuperação após reinício e comportamento perante falhas. Cada evidência deve incluir referência da operação, data/hora, Tenant, Device, SIM/slot/subscriptionId, saldos antes/depois e resultado do Backend.

**Este guia não autoriza substituir o servidor em produção, activar transferências comerciais ou declarar compatibilidade universal.**
