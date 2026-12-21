# URSINHO X BOT AUTOMATION — Tenant App 1.2.0

Aplicação Android WebView para abrir o Tenant Panel hospedado pelo Backend. Esta versão é `1.2.0`, `versionCode 5`.

- Exige URL HTTPS e rejeita endereços HTTP.
- Permite navegação interna apenas no mesmo host; links externos são enviados ao navegador.
- O painel continua a autenticar o tenant com sua própria `TENANT API KEY`; não reutilize a chave do Agent.
- Melhoria do ciclo de vida da WebView: pausa e retoma quando a aplicação sai/volta ao primeiro plano, guarda o estado de navegação em recriações e suporta atualização por gesto apenas quando a página está no topo.
- A aplicação Tenant é um painel de gestão, não o executor de transferências. Não precisa de manter um serviço nem de impedir o ecrã de dormir. As operações de SIM/USSD são executadas pelo Agent.
- minSdk 24, compileSdk 35, Java 17, Gradle 8.7.
- O workflow `Platform validation` compila o APK Debug do Tenant e publica o artefacto `URSINHO-X-APKs-DEBUG-TESTE` por 7 dias.
