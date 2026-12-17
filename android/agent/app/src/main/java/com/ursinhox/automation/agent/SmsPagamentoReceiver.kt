package com.ursinhox.automation.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import kotlin.concurrent.thread

/**
 * Caminho rápido: reage ao SMS no momento em que chega. Se falhar, o leitor da
 * caixa de SMS (SmsInboxScanner) e o leitor de notificações apanham a mensagem.
 */
class SmsPagamentoReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        val partes = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val remetente = partes.firstOrNull()?.originatingAddress ?: return
        val texto = partes.joinToString("") { it.messageBody ?: "" }
        if (!SmsPagamentoEnvio.pareceDinheiroRecebido(texto)) return

        val pendente = goAsync()
        thread {
            try {
                for (tentativa in 1..3) {
                    if (SmsPagamentoEnvio.enviar(context, remetente, texto, "SMS_DIRETO")) break
                    Thread.sleep(1500)
                }
            } finally {
                pendente.finish()
            }
        }
    }
}
