package com.ursinhox.automation.agent

import android.Manifest
import android.animation.ObjectAnimator
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var txtSims: TextView
    private lateinit var txtSaldo: TextView
    private lateinit var txtSaldoDetalhes: TextView
    private lateinit var txtLog: TextView
    private lateinit var btnAtualizarSaldo: Button
    private lateinit var editUssd: EditText
    private lateinit var editRoteiro: EditText
    private lateinit var editMegas: EditText
    private lateinit var editDestino: EditText
    private lateinit var editServidor: EditText
    private lateinit var editApiKey: EditText
    private lateinit var editDeviceId: EditText
    private lateinit var txtAgentBackendStatus: TextView
    private lateinit var txtAgentDeviceStatus: TextView
    private lateinit var txtAgentBackgroundStatus: TextView
    private lateinit var txtAgentTaskStatus: TextView
    private lateinit var txtAgentPermissionsStatus: TextView
    private lateinit var txtAgentQuotaStatus: TextView

    private val statusHandler = Handler(Looper.getMainLooper())
    private val statusRefresh = object : Runnable {
        override fun run() {
            atualizarPainelEstado()
            statusHandler.postDelayed(this, 5000L)
        }
    }

    private var simsDetetados: List<SimInfo> = emptyList()
    private var simSelecionado: SimInfo? = null
    private var ultimoResumoPagamentos: String = ""

    private val permissoesNecessarias: Array<String>
        get() {
            val base = mutableListOf(
                Manifest.permission.READ_PHONE_STATE,
                Manifest.permission.CALL_PHONE,
                Manifest.permission.ACCESS_COARSE_LOCATION
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                base.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            return base.toTypedArray()
        }

    // Leitura dos pagamentos M-Pesa e e-Mola. Pedidas no mesmo botão, mas a falta delas
    // não bloqueia a deteção de SIM nem as transferências.
    private val permissoesSms: Array<String> =
        arrayOf(
            Manifest.permission.RECEIVE_SMS,
            Manifest.permission.READ_SMS
        )

    // Recebe os logs do serviço de acessibilidade (deteção de menu + respostas enviadas).
    private val receptorLogAcessibilidade = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val texto = intent?.getStringExtra(UssdAccessibilityService.EXTRA_TEXTO_LOG)
            if (!texto.isNullOrBlank()) {
                log(texto)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        configurarNavegacao()

        // Microanimações apenas decorativas. Não representam ligação ou estado operacional.
        findViewById<View>(R.id.brandMark).apply {
            alpha = 0f
            scaleX = 0.90f
            scaleY = 0.90f
            animate()
                .alpha(1f)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(460L)
                .setInterpolator(AccelerateDecelerateInterpolator())
                .start()
        }
        ObjectAnimator.ofFloat(findViewById<View>(R.id.auroraAccent), View.ALPHA, 0.78f, 1f).apply {
            duration = 760L
            repeatCount = 0
            interpolator = AccelerateDecelerateInterpolator()
            start()
        }

        txtSims = findViewById(R.id.txtSims)
        txtSaldo = findViewById(R.id.txtSaldo)
        txtSaldoDetalhes = findViewById(R.id.txtSaldoDetalhes)
        txtLog = findViewById(R.id.txtLog)
        btnAtualizarSaldo = findViewById(R.id.btnAtualizarSaldo)
        editUssd = findViewById(R.id.editUssd)
        editRoteiro = findViewById(R.id.editRoteiro)
        editMegas = findViewById(R.id.editMegas)
        editDestino = findViewById(R.id.editDestino)
        editServidor = findViewById(R.id.editServidor)
        editApiKey = findViewById(R.id.editApiKey)
        editDeviceId = findViewById(R.id.editDeviceId)
        txtAgentBackendStatus = findViewById(R.id.txtAgentBackendStatus)
        txtAgentDeviceStatus = findViewById(R.id.txtAgentDeviceStatus)
        txtAgentBackgroundStatus = findViewById(R.id.txtAgentBackgroundStatus)
        txtAgentTaskStatus = findViewById(R.id.txtAgentTaskStatus)
        txtAgentPermissionsStatus = findViewById(R.id.txtAgentPermissionsStatus)
        txtAgentQuotaStatus = findViewById(R.id.txtAgentQuotaStatus)

        findViewById<Button>(R.id.btnBateria).setOnClickListener { abrirDefinicoesBateria() }
        findViewById<Button>(R.id.btnPedirPermissoes).setOnClickListener { pedirPermissoes() }
        findViewById<Button>(R.id.btnDetectarSims).setOnClickListener { detetarSims() }
        btnAtualizarSaldo.setOnClickListener { atualizarSaldoExibido() }
        findViewById<Button>(R.id.btnEnviarUssd).apply {
            isEnabled = false
            text = "USSD manual desativado"
            setOnClickListener { log("USSD operacional só pode ser iniciado por tarefa reclamada do Backend.") }
        }
        findViewById<Button>(R.id.btnAtivarAcessibilidade).setOnClickListener { abrirDefinicoesAcessibilidade() }
        findViewById<Button>(R.id.btnAutomatizarMenu).apply {
            isEnabled = false
            text = "Menu USSD manual desativado"
            setOnClickListener { log("Menu USSD livre desativado para impedir operações fora da autorização do Backend.") }
        }
        findViewById<Button>(R.id.btnTransferirVerificado).apply {
            isEnabled = false
            text = "Transferência apenas pelo Backend"
            setOnClickListener { log("Transferência manual bloqueada. Só executamos tarefas autorizadas e selecionadas pelo Backend.") }
        }
        findViewById<Button>(R.id.btnBuscarTarefa).setOnClickListener { buscarEExecutarTarefa() }
        findViewById<Button>(R.id.btnLigarServico).setOnClickListener { ligarServicoAutomatico() }
        findViewById<Button>(R.id.btnDesligarServico).setOnClickListener { desligarServicoAutomatico() }

        if (ConfigStore.configurado(this)) {
            editServidor.setText(ConfigStore.servidor(this))
            editApiKey.setText(ConfigStore.apiKey(this))
            editDeviceId.setText(ConfigStore.deviceId(this))
        }

        log("Versão Android detetada: API ${Build.VERSION.SDK_INT} (${Build.VERSION.RELEASE})")
        log("Backend é a autoridade para tarefas, SIM selecionado e estado final.")
        log("Execução manual livre está desativada; apenas tarefas autorizadas podem iniciar USSD.")
    }

    override fun onStart() {
        super.onStart()
        val filtro = IntentFilter(UssdAccessibilityService.ACAO_LOG_USSD)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receptorLogAcessibilidade, filtro, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(receptorLogAcessibilidade, filtro)
        }
    }

    override fun onResume() {
        super.onResume()
        // Mostra, sem repetir, se a leitura dos pagamentos está mesmo a funcionar.
        val resumo = resumoLeituraPagamentos()
        if (resumo != ultimoResumoPagamentos) {
            ultimoResumoPagamentos = resumo
            log(resumo)
        }
        atualizarPainelEstado()
        statusHandler.removeCallbacks(statusRefresh)
        statusHandler.post(statusRefresh)
    }

    override fun onStop() {
        statusHandler.removeCallbacks(statusRefresh)
        super.onStop()
        runCatching { unregisterReceiver(receptorLogAcessibilidade) }
    }


    private fun configurarNavegacao() {
        val abas = listOf(
            R.id.tabEstado to R.id.sectionEstado,
            R.id.tabLigacao to R.id.sectionLigacao,
            R.id.tabTarefas to R.id.sectionTarefas,
            R.id.tabRegisto to R.id.sectionRegisto
        )
        abas.forEach { (tabId, _) ->
            findViewById<Button>(tabId).setOnClickListener {
                selecionarAba(tabId)
            }
        }
        selecionarAba(R.id.tabEstado)
    }

    private fun selecionarAba(tabSelecionada: Int) {
        val abas = listOf(
            R.id.tabEstado to R.id.sectionEstado,
            R.id.tabLigacao to R.id.sectionLigacao,
            R.id.tabTarefas to R.id.sectionTarefas,
            R.id.tabRegisto to R.id.sectionRegisto
        )
        abas.forEach { (tabId, sectionId) ->
            val selecionada = tabId == tabSelecionada
            findViewById<View>(sectionId).visibility =
                if (selecionada) View.VISIBLE else View.GONE
            findViewById<Button>(tabId).apply {
                setBackgroundResource(
                    if (selecionada) R.drawable.bg_button_primary
                    else R.drawable.bg_button_secondary
                )
                backgroundTintList = null
                setTextColor(
                    if (selecionada) android.graphics.Color.parseColor("#06131d")
                    else ContextCompat.getColor(this@MainActivity, R.color.text_secondary)
                )
            }
        }
        findViewById<android.widget.ScrollView>(R.id.mainScroll).scrollTo(0, 0)
    }

    private fun atualizarPainelEstado() {
        val connectivity = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val activeNetwork = connectivity.activeNetwork
        val capabilities = activeNetwork?.let { connectivity.getNetworkCapabilities(it) }
        val internet = capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val validada = capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val redeTexto = when {
            validada -> "Internet validada"
            internet -> "Rede ligada, sem validação de Internet"
            else -> "Sem ligação à Internet"
        }

        val backendOk = AgentUiStatus.lastBackendSuccess(this)
        val backendAttempt = AgentUiStatus.lastBackendAttempt(this)
        val backendMessage = AgentUiStatus.backendMessage(this)
        val backendStale = backendOk <= 0L || System.currentTimeMillis() - backendOk > 2L * 60L * 1000L
        val backendTexto = when {
            backendOk > 0L -> "Último contacto aceite: ${formatarHora(backendOk)}"
            backendAttempt > 0L -> "Ainda sem contacto aceite · tentativa: ${formatarHora(backendAttempt)}"
            else -> "Aguardando primeiro contacto com o Backend"
        }
        txtAgentBackendStatus.text =
            "${if (backendStale) "⚠" else "✓"} Backend: ${if (backendStale) "sem contacto recente" else "respondeu"}\n" +
            backendTexto + "\n" +
            (backendMessage.takeIf { it.isNotBlank() }?.let { "Último resultado: $it\n" } ?: "") +
            "Rede: $redeTexto"

        val serviceText = if (AutomationForegroundService.isRunningForUi) "monitorização ativa" else "monitorização parada"
        val androidText = "Dispositivo: ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
        txtAgentDeviceStatus.text = "Agent: $serviceText\n$androidText"

        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        val batteryUnrestricted = powerManager.isIgnoringBatteryOptimizations(packageName)
        val batteryText = if (batteryUnrestricted) "✓ otimização de bateria desativada" else "⚠ otimização de bateria ainda ativa"
        val cpuText = if (AgentRuntimePrefs.isScreenOffWakeLockHeld(this)) {
            "✓ CPU protegido neste momento (ecrã apagado)"
        } else {
            "CPU protegido automaticamente quando o ecrã apagar e o serviço estiver ligado"
        }
        val autoStartText = if (AgentRuntimePrefs.autoStartEnabled(this)) {
            "✓ arranque automático autorizado após reinício"
        } else {
            "Arranque automático após reinício desligado"
        }
        val bootError = AgentRuntimePrefs.bootStartError(this)
        val powerError = AgentRuntimePrefs.powerError(this)
        txtAgentBackgroundStatus.text =
            "$batteryText\n$cpuText\n$autoStartText" +
            (bootError.takeIf { it.isNotBlank() }?.let { "\nÚltimo erro de arranque: $it" } ?: "") +
            (powerError.takeIf { it.isNotBlank() }?.let { "\nAviso CPU: $it" } ?: "")

        txtAgentTaskStatus.text = "Tarefa: " + AgentUiStatus.taskMessage(this).ifBlank { "Sem tarefa registada." }

        val core = if (temTodasPermissoes()) "✓ permissões do telefone" else "⚠ faltam permissões do telefone"
        val sms = if (temPermissoesSms()) "✓ SMS" else "⚠ SMS"
        val notifications = if (leitorNotificacoesAtivo()) "✓ notificações" else "⚠ notificações"
        val accessibility = if (servicoAcessibilidadeAtivo()) "✓ acessibilidade USSD" else "⚠ acessibilidade USSD"
        txtAgentPermissionsStatus.text =
            "$core  ·  $sms  ·  $notifications\n$accessibility\nCorrija em «Conceder permissões» ou «Configurar acessibilidade»."

        val agora = System.currentTimeMillis()
        val quotaLines = (0..1).map { slot ->
            val mb = AgentUiStatus.quotaMb(this, slot)
            val quotaAt = AgentUiStatus.quotaAt(this, slot)
            val attemptAt = AgentUiStatus.telemetryAttempt(this, slot)
            val state = when {
                mb == null || quotaAt <= 0L -> "SEM COMPROVAÇÃO"
                agora - quotaAt > 40L * 60L * 1000L -> "DESATUALIZADA"
                else -> "recente"
            }
            val quota = mb?.let { "$it MB" } ?: "não identificada"
            val validAt = if (quotaAt > 0L) formatarHora(quotaAt) else "sem registo"
            val attempted = if (attemptAt > 0L) " · tentativa: ${formatarHora(attemptAt)}" else ""
            "SIM ${slot + 1}: $quota · $state · quota comprovada: $validAt$attempted"
        }
        txtAgentQuotaStatus.text = quotaLines.joinToString("\n")
    }

    private fun formatarHora(timestamp: Long): String =
        SimpleDateFormat("dd/MM HH:mm", Locale.getDefault()).format(Date(timestamp))

    private fun abrirDefinicoesBateria() {
        // Abre diretamente a ficha desta aplicação; o utilizador escolhe Bateria > Sem restrições.
        startActivity(
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$packageName")
            )
        )
    }

    // ---------- Permissões ----------

    private fun pedirPermissoes() {
        val faltando = (permissoesNecessarias + permissoesSms).filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (faltando.isEmpty()) {
            log("Todas as permissões já concedidas.")
            abrirAcessoNotificacoesSeFaltar()
            return
        }
        ActivityCompat.requestPermissions(this, faltando.toTypedArray(), 100)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 100) {
            log(resumoLeituraPagamentos())
            abrirAcessoNotificacoesSeFaltar()
        }
    }

    private fun temTodasPermissoes(): Boolean =
        permissoesNecessarias.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }

    private fun temPermissoesSms(): Boolean =
        permissoesSms.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }

    private fun leitorNotificacoesAtivo(): Boolean =
        NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)

    private fun resumoLeituraPagamentos(): String =
        "Leitura de pagamentos M-Pesa/e-Mola: SMS ${if (temPermissoesSms()) "permitido" else "SEM PERMISSÃO"} · " +
            "notificações ${if (leitorNotificacoesAtivo()) "ativas" else "desativadas"}.\n${SmsEstado.resumo(this)}"

    private fun abrirAcessoNotificacoesSeFaltar() {
        if (leitorNotificacoesAtivo()) return
        log(
            "Para ler também as notificações de M-Pesa e e-Mola, ative o 'Ursinho X' no ecrã que vai abrir. " +
                "Se o Android bloquear, volte às informações da app, toque em ⋮ e escolha 'Permitir definições restritas'."
        )
        runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
    }

    // ---------- Deteção de SIM ----------

    private fun detetarSims() {
        if (!temTodasPermissoes()) {
            Toast.makeText(this, "Conceda as permissões primeiro (passo 1).", Toast.LENGTH_LONG).show()
            return
        }
        simsDetetados = SimManager.listarSimsAtivos(this)

        if (simsDetetados.isEmpty()) {
            txtSims.text = "Nenhum SIM detetado. Verifique se há SIMs inseridos e ativos."
            txtSaldo.text = "Nenhum SIM disponível para consulta."
            txtSaldoDetalhes.text = "A deteção dos cartões SIM não equivale a uma consulta de saldo. Insira/ative um SIM Vodacom e tente novamente."
            log("Deteção de SIM devolveu lista vazia.")
            return
        }

        val texto = StringBuilder()
        simsDetetados.forEach { sim ->
            val marcaVodacom = if (SimManager.pareceVodacom(sim)) " [VODACOM]" else ""
            texto.append("SIM ${sim.slotIndex + 1}$marcaVodacom\n")
            texto.append("  Nome: ${sim.displayName}\n")
            texto.append("  Operadora: ${sim.carrierName}\n")
            texto.append("  subscriptionId: ${sim.subscriptionId}\n")
            texto.append("  Número: ${sim.phoneNumber ?: "não disponível"}\n\n")
        }
        txtSims.text = texto.toString()

        simSelecionado = simsDetetados.firstOrNull { SimManager.pareceVodacom(it) }
        if (simSelecionado == null) {
            log("Nenhum SIM Vodacom identificado. Movitel e outras operadoras não serão usadas como substitutas.")
        } else {
            log("SIM Vodacom detetado para diagnóstico: slot ${simSelecionado!!.slotIndex + 1} (${simSelecionado!!.carrierName}). As tarefas operacionais continuam a usar exclusivamente o slot/subscriptionId escolhidos pelo Backend.")
        }
        txtSaldo.text = if (simSelecionado == null) {
            "Nenhum SIM Vodacom elegível para consulta."
        } else {
            "SIM Vodacom ${simSelecionado!!.slotIndex + 1} detetado · saldo ainda não consultado."
        }
        txtSaldoDetalhes.text = "Deteção concluída. Prima ‘Atualizar leitura de saldo’ para consultar *100#. O SIM Movitel pode ser apresentado, mas não é utilizado como substituto da linha Vodacom."
    }

    // ---------- Passo 3: API oficial (uma pergunta só) ----------

    private fun testarApiOficial() {
        val sim = simSelecionado
        if (sim == null) {
            Toast.makeText(this, "Detete os SIMs primeiro (passo 2).", Toast.LENGTH_LONG).show()
            return
        }
        if (!UssdSender.apiSuportada()) {
            log("Este aparelho é anterior ao Android 8.0 — a API oficial não existe aqui. Use os passos 4/5.")
            return
        }
        val codigo = editUssd.text.toString().trim()
        if (codigo.isBlank()) {
            Toast.makeText(this, "Escreva um código USSD.", Toast.LENGTH_SHORT).show()
            return
        }

        log("Enviando USSD '$codigo' via SIM ${sim.slotIndex + 1} (API oficial, uma troca só)...")
        UssdSender.enviar(this, sim, codigo, object : UssdSender.Callback {
            override fun onRespostaRecebida(resposta: String) {
                log("Resposta recebida:\n$resposta")
            }

            override fun onErro(codigoErro: Int, mensagem: String) {
                log("Erro ao enviar USSD ($codigoErro): $mensagem\n" +
                    "Se este código abre um menu de várias etapas (com opções tipo " +
                    "\"1. Aceitar / 2. Rejeitar\"), a API oficial não serve — use os passos 4 e 5.")
            }
        })
    }

    // ---------- Passos 4 e 5: automação completa via acessibilidade ----------

    private fun abrirDefinicoesAcessibilidade() {
        log("Abrindo Definições > Acessibilidade. Procure \"Ursinho X Automation Agent\" e ative-o.")
        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }

    private fun servicoAcessibilidadeAtivo(): Boolean {
        val ativos = Settings.Secure.getString(
            contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        return ativos.contains(packageName)
    }

    private fun automatizarMenuCompleto() {
        val sim = simSelecionado
        if (sim == null) {
            Toast.makeText(this, "Detete os SIMs primeiro (passo 2).", Toast.LENGTH_LONG).show()
            return
        }
        if (!servicoAcessibilidadeAtivo()) {
            Toast.makeText(
                this,
                "Ative o serviço de acessibilidade primeiro (passo 4).",
                Toast.LENGTH_LONG
            ).show()
            return
        }
        val codigo = editUssd.text.toString().trim()
        if (codigo.isBlank()) {
            Toast.makeText(this, "Escreva o código USSD inicial (ex: *162#).", Toast.LENGTH_SHORT).show()
            return
        }
        val passos = editRoteiro.text.toString()
            .split(",")
            .map { it.trim() }
            .filter { it.isNotEmpty() }

        UssdRoteiro.iniciar(passos)
        log("Roteiro iniciado com ${passos.size} passo(s): $passos")
        log("Discando '$codigo' via SIM ${sim.slotIndex + 1}. A partir daqui, o serviço de " +
            "acessibilidade lê o ecrã e responde sozinho a cada etapa.")

        discarUssd(sim, codigo)
    }

    private fun discarUssd(sim: SimInfo, codigo: String) {
        UssdOperacoes.discar(this, sim, codigo)
    }

    private fun log(mensagem: String) {
        txtLog.text = "${txtLog.text}\n\n$mensagem"
    }

    // ---------- Saldo exibido (consulta independente) ----------

    private fun atualizarSaldoExibido() {
        val sim = simSelecionado
        if (sim == null) {
            Toast.makeText(this, "Detete primeiro um SIM Vodacom (passo 2).", Toast.LENGTH_LONG).show()
            return
        }
        if (!servicoAcessibilidadeAtivo()) {
            Toast.makeText(this, "Ative o serviço de acessibilidade primeiro (passo 4).", Toast.LENGTH_LONG).show()
            return
        }
        if (UssdRoteiro.ativo) {
            Toast.makeText(this, "Já existe uma sessão USSD em andamento. Aguarde que termine.", Toast.LENGTH_LONG).show()
            return
        }

        AgentUiStatus.recordTelemetryAttempt(this, sim.slotIndex)
        atualizarPainelEstado()
        btnAtualizarSaldo.isEnabled = false
        txtSaldo.text = "A consultar *100# no SIM Vodacom " + (sim.slotIndex + 1) + "..."
        txtSaldoDetalhes.text = "A aguardar a resposta da operadora. Esta leitura não inicia nenhuma transferência."
        UssdOperacoes.consultarSaldoDetalhado(this, sim) { leitura ->
            val historico = UssdRoteiro.obterHistorico()
            val resumo = SaldoLeituraFormatter.formatar(leitura, historico)
            runOnUiThread {
                txtSaldo.text = resumo.estado
                txtSaldoDetalhes.text = resumo.detalhes
                btnAtualizarSaldo.isEnabled = true
                if (leitura.saldoGeralMB != null || leitura.internetTransferivelMB != null) {
                    sincronizarLeituraSaldo(sim, leitura)
                } else {
                    AgentUiStatus.telemetryFailure(this, sim.slotIndex, "Sem valores numéricos reconhecidos")
                    atualizarPainelEstado()
                    log("Consulta *100# terminou sem valores numéricos reconhecidos. A resposta original permanece visível; nenhum saldo foi inventado nem enviado como zero.")
                }
            }
        }
    }

    /** Publica apenas valores reais reconhecidos no *100#; as restantes categorias ficam no texto original. */
    private fun sincronizarLeituraSaldo(sim: SimInfo, leitura: LeituraSaldo) {
        if (!ConfigStore.configurado(this)) {
            log("Leitura *100# apresentada no Agent. Sincronização Backend não efectuada: dispositivo ainda não configurado.")
            return
        }

        Thread {
            val resultado = BackendClient.enviarStatusSim(
                baseUrl = ConfigStore.servidor(this),
                apiKey = ConfigStore.apiKey(this),
                deviceId = ConfigStore.deviceId(this),
                slot = sim.slotIndex,
                operadora = sim.carrierName,
                internetMB = leitura.saldoGeralMB,
                subscriptionId = sim.subscriptionId,
                saldoMT = null,
                internetTransferivelMB = leitura.internetTransferivelMB
            )
            runOnUiThread {
                when (resultado) {
                    is BackendClient.Resultado.Sucesso -> {
                        AgentUiStatus.backendResult(this, true, "Telemetria SIM ${sim.slotIndex + 1} sincronizada")
                        AgentUiStatus.telemetryUploaded(this, sim.slotIndex, leitura.saldoGeralMB, leitura.internetTransferivelMB)
                        txtSaldo.text = txtSaldo.text.toString() + " · sincronizado com o Backend"
                        log("Leitura *100# do SIM " + (sim.slotIndex + 1) + " sincronizada. Quota transferível só foi actualizada quando explicitamente identificada.")
                    }
                    is BackendClient.Resultado.Erro -> {
                        AgentUiStatus.backendResult(this, false, resultado.mensagem)
                        AgentUiStatus.telemetryFailure(this, sim.slotIndex, "Falha ao sincronizar")
                        txtSaldo.text = txtSaldo.text.toString() + " · sincronização pendente"
                        log("A leitura local foi apresentada, mas não foi sincronizada com o Backend: " + resultado.mensagem)
                    }
                }
            }
            runOnUiThread { atualizarPainelEstado() }
        }.start()
    }

    // ---------- Passo 6: transferência direta (MB e destino) ----------

    private fun iniciarTransferencia() {
        val sim = simSelecionado
        if (sim == null) {
            Toast.makeText(this, "Detete os SIMs primeiro (passo 2).", Toast.LENGTH_LONG).show()
            return
        }
        if (!servicoAcessibilidadeAtivo()) {
            Toast.makeText(this, "Ative o serviço de acessibilidade primeiro (passo 4).", Toast.LENGTH_LONG).show()
            return
        }
        val megas = editMegas.text.toString().trim().toIntOrNull()
        if (megas == null || megas < 100 || megas > 10240) {
            Toast.makeText(this, "Quantidade inválida (mínimo 100, máximo 10240 MB).", Toast.LENGTH_LONG).show()
            return
        }
        val destino = editDestino.text.toString().trim()
        if (destino.isBlank()) {
            Toast.makeText(this, "Escreva o número de destino.", Toast.LENGTH_SHORT).show()
            return
        }

        log("Transferindo ${megas}MB para $destino via *162#...")
        executarTransferencia(sim, megas, destino) {
            log("Sequência enviada. Toque em \"Atualizar saldo\" daqui a alguns segundos para conferir se baixou.")
        }
    }

    private fun executarTransferencia(sim: SimInfo, megas: Int, destino: String, callback: () -> Unit) {
        UssdOperacoes.executarTransferencia(this, sim, megas, destino) { runOnUiThread { callback() } }
    }

    // ---------- Entrada única para execução autorizada ----------

    /**
     * A procura manual e o serviço em segundo plano usam o mesmo executor.
     * Não manter aqui uma segunda implementação de claim/USSD, para evitar
     * diferenças de segurança, evidência ou repetição entre dois fluxos.
     */
    private fun buscarEExecutarTarefa() {
        ligarServicoAutomatico()
    }

    private fun ligarServicoAutomatico() {
        val servidor = editServidor.text.toString().trim().trimEnd('/')
        val apiKey = editApiKey.text.toString().trim()
        val deviceId = editDeviceId.text.toString().trim()

        if (servidor.isBlank() || apiKey.isBlank() || deviceId.isBlank()) {
            Toast.makeText(this, "Preencha servidor, x-api-key e device ID primeiro.", Toast.LENGTH_LONG).show()
            return
        }
        if (!ConfigStore.servidorSeguro(servidor)) {
            Toast.makeText(this, "O Backend precisa de um endereço HTTPS válido.", Toast.LENGTH_LONG).show()
            return
        }
        if (!servicoAcessibilidadeAtivo()) {
            Toast.makeText(this, "Ative o serviço de acessibilidade primeiro (passo 4).", Toast.LENGTH_LONG).show()
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            Toast.makeText(this, "Ative as notificações para veres o estado do Agent em segundo plano.", Toast.LENGTH_LONG).show()
            pedirPermissoes()
            return
        }

        ConfigStore.salvar(this, servidor, apiKey, deviceId)
        AgentRuntimePrefs.setAutoStartEnabled(this, true)
        AgentRuntimePrefs.setBootStartError(this, null)

        val intent = Intent(this, AutomationForegroundService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
            log("Monitorização ligada. Com o ecrã apagado, o Agent mantém o CPU ativo durante o serviço; após reinício, tentará restaurar a monitorização.")
        } catch (error: Exception) {
            AgentRuntimePrefs.setAutoStartEnabled(this, false)
            val message = "Não foi possível iniciar a monitorização: ${error.javaClass.simpleName}"
            AgentRuntimePrefs.setBootStartError(this, message)
            log(message)
            Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        }
        atualizarPainelEstado()
    }

    private fun desligarServicoAutomatico() {
        AgentRuntimePrefs.setAutoStartEnabled(this, false)
        stopService(Intent(this, AutomationForegroundService::class.java))
        AgentRuntimePrefs.setScreenOffWakeLockHeld(this, false)
        log("Monitorização desligada. O Agent não será iniciado automaticamente após reinício.")
        atualizarPainelEstado()
    }
}
