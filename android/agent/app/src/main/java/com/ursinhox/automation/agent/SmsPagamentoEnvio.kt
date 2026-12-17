package com.ursinhox.automation.agent

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Envio de um SMS de dinheiro recebido ao Backend. Repetir é seguro: o Backend
 * ignora referências repetidas. O Backend também confere o remetente.
 */
object SmsPagamentoEnvio {

    private val pareceRecebimento = Regex("(recebeste|recebeu)", RegexOption.IGNORE_CASE)
    private val temValor = Regex("\\d\\s*MT\\b", RegexOption.IGNORE_CASE)

    /** Filtro local: só sai do telefone o que parece um recebimento de dinheiro. */
    fun pareceDinheiroRecebido(texto: String): Boolean =
        pareceRecebimento.containsMatchIn(texto) && temValor.containsMatchIn(texto)

    /** true quando o Backend respondeu (aceitou, ou recusou por formato/remetente). */
    fun enviar(context: Context, remetente: String, texto: String, origem: String = "SMS"): Boolean {
        if (!ConfigStore.configurado(context)) return false

        val url = "${ConfigStore.servidor(context).trimEnd('/')}" +
            "/automation/device/${ConfigStore.deviceId(context)}/pagamento-sms"
        val corpo = JSONObject().put("remetente", remetente).put("texto", texto).toString()

        return try {
            val c = URL(url).openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.setRequestProperty("x-api-key", ConfigStore.apiKey(context))
            c.setRequestProperty("Content-Type", "application/json")
            c.connectTimeout = 5000
            c.readTimeout = 5000
            c.doOutput = true
            c.outputStream.use { it.write(corpo.toByteArray()) }
            val codigo = c.responseCode
            c.disconnect()
            SmsEstado.registarEnvio(context, origem, codigo)
            codigo in 200..299 || codigo == 422
        } catch (e: Exception) {
            SmsEstado.registarEnvio(context, origem, -1)
            false
        }
    }
}
