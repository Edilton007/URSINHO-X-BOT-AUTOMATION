package com.ursinhox.automation.agent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony
import androidx.core.content.ContextCompat

/**
 * Lê a caixa de SMS e envia ao Backend os recebimentos de dinheiro (M-Pesa e e-Mola).
 * Cobre o que o aviso em tempo real não apanha: SMS atrasados pela operadora,
 * telefone reiniciado, sem rede ou com a app fechada. Só avança a marca de leitura
 * quando todos os envios foram respondidos; o Backend ignora repetidos.
 */
object SmsInboxScanner {

    private const val PREFS = "ursinho_sms"
    private const val CHAVE_ULTIMA = "ultimo_varrido_ms"
    private const val JANELA_INICIAL_MS = 48L * 60L * 60L * 1000L
    private const val SOBREPOSICAO_MS = 10L * 60L * 1000L

    private val jaEnviados = LinkedHashSet<String>()

    @Synchronized
    fun varrer(context: Context) {
        if (!ConfigStore.configurado(context)) return
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            SmsEstado.registarVarredura(context, semPermissao = true)
            return
        }

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val agora = System.currentTimeMillis()
        val desde = prefs.getLong(CHAVE_ULTIMA, agora - JANELA_INICIAL_MS) - SOBREPOSICAO_MS

        val cursor = context.contentResolver.query(
            Telephony.Sms.Inbox.CONTENT_URI,
            arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
            "${Telephony.Sms.DATE} > ?",
            arrayOf(desde.toString()),
            "${Telephony.Sms.DATE} ASC"
        ) ?: return

        var tudoRespondido = true
        cursor.use { c ->
            val iEndereco = c.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
            val iCorpo = c.getColumnIndexOrThrow(Telephony.Sms.BODY)
            val iData = c.getColumnIndexOrThrow(Telephony.Sms.DATE)
            while (c.moveToNext()) {
                val endereco = c.getString(iEndereco) ?: continue
                val corpo = c.getString(iCorpo) ?: continue
                if (!SmsPagamentoEnvio.pareceDinheiroRecebido(corpo)) continue

                val chave = "${c.getLong(iData)}|${corpo.hashCode()}"
                if (jaEnviados.contains(chave)) continue

                if (SmsPagamentoEnvio.enviar(context, endereco, corpo, "CAIXA_SMS")) {
                    jaEnviados.add(chave)
                    if (jaEnviados.size > 500) jaEnviados.remove(jaEnviados.first())
                } else {
                    tudoRespondido = false
                }
            }
        }

        SmsEstado.registarVarredura(context, semPermissao = false)
        if (tudoRespondido) prefs.edit().putLong(CHAVE_ULTIMA, agora).apply()
    }
}
