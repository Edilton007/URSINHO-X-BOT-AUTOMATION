package com.ursinhox.automation.agent

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import kotlin.concurrent.thread

/**
 * Terceira via de leitura dos pagamentos: as notificações da app de mensagens.
 * Funciona mesmo quando o Android não deixa a app ler a caixa de SMS. Só lê
 * notificações cujo remetente é M-Pesa ou e-Mola e que parecem dinheiro recebido;
 * ignora todas as outras. O Backend decide e ignora repetidos.
 */
class SmsNotificacaoListener : NotificationListenerService() {

    private val remetentePermitido = Regex("^(mpesa|emola)$", RegexOption.IGNORE_CASE)
    private val vistos = LinkedHashSet<String>()

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val notificacao = sbn?.notification ?: return
        val extras = notificacao.extras ?: return

        val titulo = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: return
        if (!remetentePermitido.matches(titulo.replace(" ", "").replace("-", ""))) return

        val texto = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: return
        if (!SmsPagamentoEnvio.pareceDinheiroRecebido(texto)) return

        val marca = "${sbn.postTime}|${texto.hashCode()}"
        synchronized(vistos) {
            if (!vistos.add(marca)) return
            if (vistos.size > 200) vistos.remove(vistos.first())
        }

        val contexto = applicationContext
        thread {
            for (tentativa in 1..3) {
                if (SmsPagamentoEnvio.enviar(contexto, titulo, texto, "NOTIFICACAO")) break
                Thread.sleep(2000)
            }
        }
    }
}
