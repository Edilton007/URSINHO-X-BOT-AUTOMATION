# URSINHO X BOT AUTOMATION — Android Agent 0.6.0

**✨ BY Edilton Ronaldo**

O Agent é o executor Android da plataforma. Deteta SIMs, publica telemetria, consulta tarefas autenticadas, reclama uma tarefa e executa apenas o SIM/slot/subscriptionId definido pelo Backend. Não escolhe tenant, licença, preço, quantidade, destino ou estado final.

## Requisitos e compilação

- Android minSdk 24 para instalação/interface/deteção.
- Java 17, compileSdk 35 e Gradle 8.7.
- Versão desta atualização: `0.6.0`, `versionCode 8`.
- O workflow `Platform validation` compila os APKs Debug do Agent e Tenant e publica o artefacto `URSINHO-X-APKs-DEBUG-TESTE` por 7 dias. São builds de teste, não APKs de produção assinados.

## Configuração no aparelho

1. Instale o APK Debug produzido pelo workflow.
2. Abra o app e conceda as permissões solicitadas para SIM/telefone, SMS e notificações.
3. Informe o endereço base HTTPS do Backend, a chave individual do Device e o `Device ID` provisionado na consola `/master/`.
4. Detete os SIMs e confirme operadora, `slotIndex` e `subscriptionId`.
5. Ative o serviço de acessibilidade para interpretar os diálogos USSD.
6. No ecrã **Estado**, abra as opções de bateria e escolha **Sem restrições**. Em Samsung, adicione também o Agent a **Definições > Bateria > Limites de utilização em segundo plano > Nunca suspensas**.
7. Entre em **Tarefas** e ligue **Monitorização automática**. Este primeiro arranque é uma ação explícita do utilizador e autoriza o arranque automático após reinício/atualização.
8. Confirme que a notificação persistente do Agent está visível. O botão **Desligar monitorização** desliga o serviço e revoga o arranque automático.

## Continuidade com o ecrã apagado

- O serviço de primeiro plano usa o tipo `specialUse`, porque o trabalho principal é automação contínua de SIM/USSD e não apenas sincronização de ficheiros. O subtipo está declarado no Manifest.
- O Agent adquire um `PARTIAL_WAKE_LOCK` apenas enquanto a monitorização está ativa e o ecrã está apagado. Liberta-o ao acender o ecrã ou parar o serviço. Isto consome bateria adicional enquanto o ecrã permanece apagado.
- A fila é consultada a cada 20 segundos com o ecrã ligado e a cada 30 segundos com o ecrã apagado. Quando o Backend falha, o intervalo cresce progressivamente até 120 segundos.
- Depois de reiniciar o telefone ou atualizar o APK, o Agent tenta restaurar o serviço se o utilizador o tinha ligado previamente.
- O Android pode impedir o arranque depois de um force-stop do utilizador. Fabricantes também podem impor gestão própria de energia. A isenção de bateria reduz essas restrições, mas não as elimina todas.
- O bloqueio parcial mantém o CPU ativo; não força o ecrã a acender. Alguns menus USSD podem depender do diálogo do sistema e exigem validação física no aparelho. Não é possível prometer operação universal em todos os modelos/operadoras com o ecrã sempre apagado.

## Limites de segurança

- A transferência manual e o envio livre de códigos USSD continuam desativados. A procura manual e o serviço em segundo plano usam o mesmo executor. A transferência só começa após claim aceite pelo Backend.
- O Agent confirma `slotIndex`, `subscriptionId`, operadora e `simId` da tarefa. Divergência bloqueia a operação; nunca escolhe outro SIM como fallback.
- Saldo geral de Internet e quota mensal transferível continuam separados. Uma leitura geral não é convertida em quota transferível.
- Respostas USSD ambíguas continuam em revisão. Não existe conclusão só porque o Agent fechou o diálogo.
- Não teste transferência real sem licença, SIM Vodacom de teste, autorização e `AUTOMATION_ALLOW_EXECUTION=true` configurado no Backend depois de todos os testes.

## Nota de distribuição

O tipo `specialUse` e a finalidade específica estão declarados no Manifest. Uma publicação na Google Play exige declarar e justificar esse caso na Play Console; a aprovação é decisão da Google.

