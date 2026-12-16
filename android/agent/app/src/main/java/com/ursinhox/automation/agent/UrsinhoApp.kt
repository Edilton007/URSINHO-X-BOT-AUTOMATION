package com.ursinhox.automation.agent

import android.app.Application
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread

/**
 * Vigia a caixa de SMS enquanto o processo da app existir: lê ao arrancar, quando
 * chega um SMS novo (com pequena espera) e de 5 em 5 minutos. Sem polling pesado:
 * cada leitura é uma consulta só às mensagens desde a última marca.
 */
class UrsinhoApp : Application() {

    private val fio = HandlerThread("ursinho-sms").apply { start() }
    private val handler by lazy { Handler(fio.looper) }

    private val varrer = Runnable {
        try {
            SmsInboxScanner.varrer(applicationContext)
        } catch (e: Exception) {
            android.util.Log.w("UrsinhoSms", "Leitura da caixa de SMS falhou: ${e.message}")
        }
    }

    private val periodico = object : Runnable {
        override fun run() {
            varrer.run()
            handler.postDelayed(this, INTERVALO_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        try {
            contentResolver.registerContentObserver(
                Uri.parse("content://sms"),
                true,
                object : ContentObserver(handler) {
                    override fun onChange(selfChange: Boolean) {
                        handler.removeCallbacks(varrer)
                        handler.postDelayed(varrer, 3000L)
                    }
                }
            )
        } catch (e: Exception) {
            android.util.Log.w("UrsinhoSms", "Observador de SMS indisponível: ${e.message}")
        }
        handler.postDelayed(periodico, 5000L)
    }

    companion object {
        private const val INTERVALO_MS = 5L * 60L * 1000L
    }
}
