package com.ursinhox.automation.agent

import android.content.Context

/**
 * Preferências de continuidade configuradas pelo proprietário do dispositivo.
 * Não concedem autorização a transferências; apenas controlam o ciclo de vida local.
 */
internal object AgentRuntimePrefs {
    private const val PREFS = "ursinho_agent_runtime"
    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun autoStartEnabled(context: Context): Boolean =
        prefs(context).getBoolean("auto_start_enabled", false)

    fun setAutoStartEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean("auto_start_enabled", enabled).apply()
    }

    fun keepCpuAwakeWithScreenOff(context: Context): Boolean =
        prefs(context).getBoolean("keep_cpu_awake_screen_off", true)

    fun setScreenOffWakeLockHeld(context: Context, held: Boolean) {
        prefs(context).edit().putBoolean("screen_off_wake_lock_held", held).apply()
    }

    fun isScreenOffWakeLockHeld(context: Context): Boolean =
        prefs(context).getBoolean("screen_off_wake_lock_held", false)

    fun setBootStartError(context: Context, message: String?) {
        prefs(context).edit().putString("boot_start_error", message?.take(180).orEmpty()).apply()
    }

    fun bootStartError(context: Context): String =
        prefs(context).getString("boot_start_error", "") ?: ""

    fun setPowerError(context: Context, message: String?) {
        prefs(context).edit().putString("power_error", message?.take(180).orEmpty()).apply()
    }

    fun powerError(context: Context): String =
        prefs(context).getString("power_error", "") ?: ""
}
