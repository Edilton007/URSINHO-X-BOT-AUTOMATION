package com.ursinhox.automation.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Restaura apenas um serviço que o utilizador já tinha ligado explicitamente.
 * Não reclama nem executa operações dentro do receiver.
 */
class AutomationBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return

        if (!AgentRuntimePrefs.autoStartEnabled(context)) return
        if (!ConfigStore.configurado(context)) {
            AgentRuntimePrefs.setBootStartError(context, "Configuração do dispositivo incompleta.")
            return
        }

        val serviceIntent = Intent(context, AutomationForegroundService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
            AgentRuntimePrefs.setBootStartError(context, null)
            AgentUiStatus.taskStatus(context, "Telefone reiniciado ou Agent atualizado; monitorização a ser restaurada.")
        } catch (error: Exception) {
            val message = error.javaClass.simpleName + ": " + (error.message ?: "início bloqueado")
            AgentRuntimePrefs.setBootStartError(context, message)
            Log.e("UrsinhoAgent", "Não foi possível restaurar o serviço.", error)
        }
    }
}
