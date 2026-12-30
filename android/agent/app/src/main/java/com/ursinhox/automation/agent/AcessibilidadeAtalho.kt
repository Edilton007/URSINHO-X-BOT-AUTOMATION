package com.ursinhox.automation.agent

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Toast

/**
 * Leva o utilizador o mais perto possível do interruptor do serviço de acessibilidade, em qualquer
 * idioma e fabricante. Tenta, por ordem:
 *  1. a página do próprio serviço (Android 11+ em ROMs que a suportam): só resta ligar o interruptor;
 *  2. a lista de acessibilidade com o nosso item realçado (Settings do Android puro e ROMs compatíveis);
 *  3. a página geral de acessibilidade.
 * Em todos os casos mostra o nome exato do serviço, que é o mesmo em todos os idiomas.
 * Isto só abre ecrãs do Android: ativar o serviço continua a ser uma ação do utilizador.
 */
internal object AcessibilidadeAtalho {

    enum class Nivel { DETALHES_DO_SERVICO, LISTA_REALCADA, PAGINA_GERAL }

    private const val ACAO_DETALHES = "android.settings.ACCESSIBILITY_DETAILS_SETTINGS"
    private const val CHAVE_ARG = ":settings:fragment_args_key"
    private const val CHAVE_ARGS_MOSTRAR = ":settings:show_fragment_args"

    fun nomeDoServico(context: Context): String {
        val componente = ComponentName(context, UssdAccessibilityService::class.java)
        return runCatching {
            val pm = context.packageManager
            pm.getServiceInfo(componente, PackageManager.GET_META_DATA).loadLabel(pm).toString()
        }.getOrDefault("Ursinho X Agent")
    }

    fun abrir(context: Context): Nivel {
        val componente = ComponentName(context, UssdAccessibilityService::class.java)
        val plano = componente.flattenToString()
        val nome = nomeDoServico(context)
        Toast.makeText(
            context,
            "Ative o interruptor de «$nome». Se o Android avisar de definições restritas, toque em ⋮ na ficha da app e permita.",
            Toast.LENGTH_LONG
        ).show()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val detalhes = Intent(ACAO_DETALHES).putExtra(Intent.EXTRA_COMPONENT_NAME, plano)
            if (tentar(context, detalhes)) return Nivel.DETALHES_DO_SERVICO
        }

        val realcada = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            .putExtra(CHAVE_ARG, plano)
            .putExtra(CHAVE_ARGS_MOSTRAR, Bundle().apply { putString(CHAVE_ARG, plano) })
        if (tentar(context, realcada)) return Nivel.LISTA_REALCADA

        tentar(context, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        return Nivel.PAGINA_GERAL
    }

    private fun tentar(context: Context, intent: Intent): Boolean =
        try {
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
}
