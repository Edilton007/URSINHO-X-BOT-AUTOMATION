package com.ursinhox.automation.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Envia ao Backend os SMS de recebimento de dinheiro (M-Pesa "Recebeste" e
 * e-Mola "Recebeu"). O Backend decide pelo remetente e pelo formato; aqui só
 * se filtra o que claramente não é um recebimento, para não enviar SMS pessoais.
 */
class SmsPagamentoReceiver : BroadcastReceiver() {

    private val pareceRecebimento = Regex("(recebeste|recebeu)", RegexOption.IGNORE_CASE)
    private val temValor = Regex("\\d\\s*MT\\b", RegexOption.IGNORE_CASE)

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        if (!ConfigStore.configurado(context)) return

        val partes = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val remetente = partes.firstOrNull()?.originatingAddress ?: return
        val texto = partes.joinToString("") { it.messageBody ?: "" }
        if (!pareceRecebimento.containsMatchIn(texto) || !temValor.containsMatchIn(texto)) return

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
