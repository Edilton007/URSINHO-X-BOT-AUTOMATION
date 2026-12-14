package com.ursinhox.automation.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Envia ao Backend apenas os SMS "Recebeste" do remetente M-Pesa. */
class SmsPagamentoReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        if (!ConfigStore.configurado(context)) return

        val partes = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val remetente = partes.firstOrNull()?.originatingAddress ?: return
        if (!remetente.replace("-", "").equals("mpesa", ignoreCase = true)) return
        val texto = partes.joinToString("") { it.messageBody ?: "" }
        if (!texto.contains("Recebeste", ignoreCase = true)) return

        val url = "${ConfigStore.servidor(context).trimEnd('/')}" +
            "/automation/device/${ConfigStore.deviceId(context)}/pagamento-sms"
        val apiKey = ConfigStore.apiKey(context)
        val corpo = JSONObject().put("remetente", remetente).put("texto", texto).toString()
        val pendente = goAsync()

        thread {
            try {
                // O Backend ignora repetidos, por isso tentar de novo é seguro.
                for (tentativa in 1..2) {
                    if (enviar(url, apiKey, corpo)) break
                    Thread.sleep(1000)
                }
            } finally {
                pendente.finish()
            }
        }
    }

    private fun enviar(url: String, apiKey: String, corpo: String): Boolean = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = "POST"
        c.setRequestProperty("x-api-key", apiKey)
        c.setRequestProperty("Content-Type", "application/json")
        c.connectTimeout = 3000
        c.readTimeout = 3000
        c.doOutput = true
        c.outputStream.use { it.write(corpo.toByteArray()) }
        val codigo = c.responseCode
        c.disconnect()
        codigo in 200..299 || codigo == 422
    } catch (e: Exception) {
        false
    }
}
