package com.ursinhox.automation.agent

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

/** Atalho "Parar Agent" (toque longo no ícone da app). */
class PararAgentActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Parar o Agent?")
            .setMessage("Deixa de receber tarefas até voltar a iniciar. Não pare durante uma transferência.")
            .setPositiveButton("Parar") { _, _ ->
                stopService(Intent(this, AutomationForegroundService::class.java))
                Toast.makeText(this, "Agent parado.", Toast.LENGTH_SHORT).show()
                finish()
            }
            .setNegativeButton("Cancelar") { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }
}
