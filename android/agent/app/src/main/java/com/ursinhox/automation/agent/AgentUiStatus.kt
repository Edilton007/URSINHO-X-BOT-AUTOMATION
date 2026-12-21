package com.ursinhox.automation.agent

import android.content.Context

/**
 * Dados exclusivamente visuais. Nunca autorizam nem bloqueiam operações.
 * A quota comprovada só recebe nova data quando o Backend confirma o envio
 * de uma leitura explicitamente identificada como transferível.
 */
internal object AgentUiStatus {
    private const val PREFS = "ursinho_agent_ui_status"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun backendResult(context: Context, success: Boolean, message: String) {
        val now = System.currentTimeMillis()
        val editor = prefs(context).edit()
            .putLong("backend_attempt_ms", now)
            .putString("backend_message", message.take(180))
        if (success) editor.putLong("backend_success_ms", now)
        editor.apply()
    }

    fun lastBackendAttempt(context: Context): Long =
        prefs(context).getLong("backend_attempt_ms", 0L)

    fun lastBackendSuccess(context: Context): Long =
        prefs(context).getLong("backend_success_ms", 0L)

    fun backendMessage(context: Context): String =
        prefs(context).getString("backend_message", "") ?: ""

    fun taskStatus(context: Context, message: String) {
        prefs(context).edit()
            .putString("task_message", message.take(220))
            .putLong("task_updated_ms", System.currentTimeMillis())
            .apply()
    }

    fun taskMessage(context: Context): String =
        prefs(context).getString("task_message", "") ?: ""

    fun telemetryAttempt(context: Context, slot: Int): Long =
        prefs(context).getLong("sim_${slot}_attempt_ms", 0L)

    fun recordTelemetryAttempt(context: Context, slot: Int) {
        prefs(context).edit()
            .putLong("sim_${slot}_attempt_ms", System.currentTimeMillis())
            .apply()
    }

    fun quotaMb(context: Context, slot: Int): Int? {
        val p = prefs(context)
        val key = "sim_${slot}_quota_mb"
        return if (p.contains(key)) p.getInt(key, 0) else null
    }

    fun quotaAt(context: Context, slot: Int): Long =
        prefs(context).getLong("sim_${slot}_quota_ms", 0L)

    fun telemetryFailure(context: Context, slot: Int, message: String) {
        prefs(context).edit()
            .putString("sim_${slot}_upload_state", message.take(100))
            .apply()
    }

    fun telemetryUploaded(context: Context, slot: Int, internetMb: Int?, quotaMb: Int?) {
        val now = System.currentTimeMillis()
        val editor = prefs(context).edit()
            .putLong("sim_${slot}_upload_ms", now)
            .putString(
                "sim_${slot}_upload_state",
                if (quotaMb != null) "Quota transferível comunicada"
                else "Enviada sem quota transferível identificada"
            )
        if (internetMb != null) editor.putInt("sim_${slot}_internet_mb", internetMb)
        if (quotaMb != null) {
            editor.putInt("sim_${slot}_quota_mb", quotaMb)
            editor.putLong("sim_${slot}_quota_ms", now)
        }
        editor.apply()
    }
}
