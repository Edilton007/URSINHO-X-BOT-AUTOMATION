package com.ursinhox.automation.agent

import android.content.Context

/**
 * Memória curta do que a leitura de pagamentos já fez, para a app mostrar ao utilizador
 * se o SMS está mesmo a chegar ao servidor (sem isto a falha era invisível).
 */
object SmsEstado {

    private const val PREFS = "ursinho_sms_estado"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** codigo: resposta HTTP do servidor, ou -1 quando não houve ligação. */
    fun registarEnvio(context: Context, origem: String, codigo: Int) {
        val p = prefs(context)
        val aceite = codigo in 200..299 || codigo == 422
        p.edit()
            .putLong("ultimo_envio_ms", System.currentTimeMillis())
            .putString("ultima_origem", origem)
            .putInt("ultimo_codigo", codigo)
            .putInt("total_respondidos", p.getInt("total_respondidos", 0) + if (aceite) 1 else 0)
            .putInt("total_falhados", p.getInt("total_falhados", 0) + if (aceite) 0 else 1)
            .apply()
    }

    fun registarVarredura(context: Context, semPermissao: Boolean) {
        prefs(context).edit()
            .putLong("ultima_varredura_ms", System.currentTimeMillis())
            .putBoolean("varredura_sem_permissao", semPermissao)
            .apply()
    }

    fun resumo(context: Context): String {
        val p = prefs(context)
        val ultimoEnvio = p.getLong("ultimo_envio_ms", 0L)
        val varredura = p.getLong("ultima_varredura_ms", 0L)
        val formato = java.text.SimpleDateFormat("dd/MM HH:mm:ss", java.util.Locale.getDefault())
        val envio =
            if (ultimoEnvio == 0L) "nenhum SMS enviado ao servidor ainda"
            else "último envio ${formato.format(ultimoEnvio)} via ${p.getString("ultima_origem", "?")} (resposta ${p.getInt("ultimo_codigo", 0)})"
        val leitura =
            if (varredura == 0L) "caixa de SMS ainda não lida"
            else "caixa lida em ${formato.format(varredura)}" + if (p.getBoolean("varredura_sem_permissao", false)) " (SEM permissão de SMS)" else ""
        return "$envio; $leitura; respondidos ${p.getInt("total_respondidos", 0)}, falhados ${p.getInt("total_falhados", 0)}"
    }
}
