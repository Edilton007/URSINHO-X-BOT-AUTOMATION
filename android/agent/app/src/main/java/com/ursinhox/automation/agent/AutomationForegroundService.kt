package com.ursinhox.automation.agent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import kotlin.concurrent.thread

class AutomationForegroundService : Service() {

    companion object {

        private const val CANAL_ID =
            "ursinho_automation_canal"

        private const val NOTIF_ID =
            1001

        @Volatile
        var isRunningForUi: Boolean = false
            private set

        private const val INTERVALO_TAREFAS_ECRA_LIGADO_MS = 20000L
        private const val INTERVALO_TAREFAS_ECRA_APAGADO_MS = 30000L
        private const val BACKOFF_MAX_MS = 120000L

        private const val INTERVALO_TELEMETRIA_MS =
            30L * 60L * 1000L

        private const val TELEMETRIA_PREFS =
            "ursinho_telemetria"

        private const val CHAVE_ULTIMA_TELEMETRIA =
            "ultima_telemetria_ms"

        private const val INTERVALO_ENTRE_SIMS_MS =
            4000L

        private const val RETENTAR_TELEMETRIA_MS =
            60000L

        private const val ESPERA_USSD_MS =
            2500L

        // A operadora pode demorar a atualizar o saldo depois da transferência:
        // se a leitura "depois" ainda for igual à de "antes", lê de novo.
        private const val ESPERA_RELEITURA_MS =
            12000L

        private const val MAX_LEITURAS_DEPOIS =
            4

        // Rede de segurança: uma tarefa nunca deve bloquear o Agent para sempre.
        private const val TEMPO_MAXIMO_TAREFA_MS =
            8L * 60L * 1000L
    }

    private val handler =
        Handler(
            Looper.getMainLooper()
        )

    @Volatile
    private var executandoTarefa = false

    @Volatile
    private var inicioTarefaMs = 0L

    @Volatile
    private var telemetriaEmExecucao = false

    @Volatile
    private var telemetriaAgendada = false

    @Volatile
    private var servicoAtivo = false

    @Volatile
    private var loopJaIniciado = false

    @Volatile
    private var timedOutForUi = false

    @Volatile
    private var pollScheduled = false

    @Volatile
    private var connectionFailures = 0

    private var screenReceiverRegistered = false
    private var partialWakeLock: PowerManager.WakeLock? = null

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            atualizarWakeLockParaEstadoDoEcrã()
        }
    }

    override fun onBind(
        intent: Intent?
    ): IBinder? = null

    override fun onCreate() {

        super.onCreate()

        criarCanalNotificacao()
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        partialWakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "$packageName:AgentScreenOff"
        ).apply {
            setReferenceCounted(false)
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(screenReceiver, filter)
        }
        screenReceiverRegistered = true
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int
    ): Int {

        servicoAtivo =
            true
        isRunningForUi = true
        timedOutForUi = false
        AgentRuntimePrefs.setBootStartError(this, null)
        atualizarWakeLockParaEstadoDoEcrã()

        val notification = construirNotificacao(
            "Ursinho X Agent ativo — monitorização contínua"
        )
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                NOTIF_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIF_ID, notification)
        }

        if (loopJaIniciado) {
            return START_STICKY
        }

        loopJaIniciado =
            true
        AgentUiStatus.taskStatus(this, "Monitorização ligada; a aguardar tarefas autorizadas.")

        agendarProximaVerificacao()
        agendarProximaTelemetria()

        return START_STICKY
    }

    /**
     * Safety fallback if a future platform reports a foreground-service timeout.
     * The Agent uses specialUse for ongoing SIM/USSD automation, not dataSync.
     */
    override fun onTimeout(startId: Int, fgsType: Int) {
        android.util.Log.w(
            "UrsinhoAgent",
            "Foreground service timeout: type=$fgsType. Stopping cleanly; user restart may be required."
        )
        servicoAtivo = false
        isRunningForUi = false
        timedOutForUi = true
        AgentUiStatus.taskStatus(this, "Serviço interrompido pelo sistema. Reabra o Agent para retomar.")
        loopJaIniciado = false
        pollScheduled = false
        handler.removeCallbacksAndMessages(null)
        libertarWakeLock()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf(startId)
    }

    override fun onDestroy() {

        servicoAtivo =
            false
        isRunningForUi = false
        if (!timedOutForUi) {
            AgentUiStatus.taskStatus(this, "Monitorização parada.")
        }

        loopJaIniciado =
            false

        telemetriaEmExecucao =
            false

        telemetriaAgendada =
            false
        pollScheduled = false

        handler.removeCallbacksAndMessages(null)
        libertarWakeLock()

        if (screenReceiverRegistered) {
            runCatching { unregisterReceiver(screenReceiver) }
            screenReceiverRegistered = false
        }

        super.onDestroy()
    }

    /* ============================================================
       CICLO DE TAREFAS
    ============================================================ */

    private fun agendarProximaVerificacao() {
        if (!servicoAtivo || pollScheduled) return

        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        val baseDelay = if (powerManager.isInteractive) {
            INTERVALO_TAREFAS_ECRA_LIGADO_MS
        } else {
            INTERVALO_TAREFAS_ECRA_APAGADO_MS
        }
        val multiplier = 1L shl connectionFailures.coerceIn(0, 2)
        val delay = (baseDelay * multiplier).coerceAtMost(BACKOFF_MAX_MS)

        pollScheduled = true
        handler.postDelayed({
            pollScheduled = false
            verificarTarefas()
        }, delay)
    }

    /**
     * O ecrã apagado pode suspender o CPU mesmo com um serviço em primeiro plano.
     * O bloqueio parcial só fica ativo enquanto a monitorização está ligada e o
     * ecrã está apagado; é libertado imediatamente quando o ecrã acende ou o serviço pára.
     */
    private fun atualizarWakeLockParaEstadoDoEcrã() {
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        val deveManterCpu = servicoAtivo &&
            AgentRuntimePrefs.keepCpuAwakeWithScreenOff(this) &&
            !powerManager.isInteractive

        if (deveManterCpu) {
            runCatching {
                partialWakeLock?.let { lock ->
                    if (!lock.isHeld) lock.acquire()
                    AgentRuntimePrefs.setScreenOffWakeLockHeld(this, lock.isHeld)
                }
            }.onFailure {
                AgentRuntimePrefs.setScreenOffWakeLockHeld(this, false)
                AgentRuntimePrefs.setPowerError(this, "Bloqueio parcial do CPU indisponível: ${it.javaClass.simpleName}")
            }
        } else {
            libertarWakeLock()
        }
    }

    private fun libertarWakeLock() {
        runCatching {
            partialWakeLock?.let { if (it.isHeld) it.release() }
        }
        AgentRuntimePrefs.setScreenOffWakeLockHeld(this, false)
    }

    private fun verificarTarefas() {

        if (!servicoAtivo) {
            return
        }

        if (
            executandoTarefa &&
            System.currentTimeMillis() - inicioTarefaMs > TEMPO_MAXIMO_TAREFA_MS
        ) {
            executandoTarefa = false
            atualizarNotificacao(
                "Tarefa anterior sem resposta há mais de 8 min: libertada. O Backend mantém-na em revisão."
            )
        }

        if (
            executandoTarefa ||
            telemetriaEmExecucao
        ) {

            agendarProximaVerificacao()
            return
        }

        if (
            !ConfigStore.configurado(
                this
            )
        ) {

            agendarProximaVerificacao()
            return
        }

        val servidor =
            ConfigStore.servidor(
                this
            )

        val apiKey =
            ConfigStore.apiKey(
                this
            )

        val deviceId =
            ConfigStore.deviceId(
                this
            )

        thread {

            val resultado =
                BackendClient.buscarTarefas(
                    servidor,
                    apiKey,
                    deviceId
                )

            when (resultado) {

                is BackendClient.Resultado.Erro -> {
                    connectionFailures = (connectionFailures + 1).coerceAtMost(4)
                    AgentUiStatus.backendResult(this, false, resultado.mensagem)

                    atualizarNotificacao(
                        "Ursinho X Automation — erro de conexão, tentando novamente..."
                    )

                    agendarProximaVerificacao()
                }

                is BackendClient.Resultado.Sucesso -> {
                    connectionFailures = 0
                    AgentUiStatus.backendResult(this, true, "Consulta de tarefas respondida")

                    val tarefa =
                        resultado.valor.firstOrNull()

                    if (tarefa == null) {
                        AgentUiStatus.taskStatus(this, "Sem tarefa pendente na fila.")

                        atualizarNotificacao(
                            "Ursinho X Automation ativo — sem tarefas pendentes."
                        )

                        agendarProximaVerificacao()
                        return@thread
                    }

                    /*
                     * O Backend escolheu o SIM.
                     *
                     * O Agent não pode trocar:
                     *
                     * simId
                     * simSlot
                     *
                     * por outro SIM.
                     */

                    if (
                        tarefa.simSlot != 0 &&
                        tarefa.simSlot != 1
                    ) {

                        atualizarNotificacao(
                            "Tarefa ${tarefa.id} possui simSlot inválido: ${tarefa.simSlot}."
                        )

                        agendarProximaVerificacao()
                        return@thread
                    }

                    val simDaTarefa =
                        SimManager
                            .listarSimsAtivos(
                                this
                            )
                            .firstOrNull {
                                it.slotIndex == tarefa.simSlot &&
                                    it.subscriptionId == tarefa.subscriptionId
                            }

                    if (simDaTarefa == null) {

                        atualizarNotificacao(
                            "Tarefa pede slot ${tarefa.simSlot} / subscriptionId ${tarefa.subscriptionId}, mas essa subscrição não está disponível. Nenhum SIM alternativo será usado."
                        )

                        agendarProximaVerificacao()
                        return@thread
                    }

                    if (!SimManager.pareceVodacom(simDaTarefa)) {
                        atualizarNotificacao(
                            "Tarefa bloqueada: o slot/subscriptionId indicado pelo Backend não está numa linha Vodacom."
                        )
                        agendarProximaVerificacao()
                        return@thread
                    }

                    /*
                     * Verificação local de identidade do SIM.
                     *
                     * O Backend utiliza:
                     *
                     * deviceId-SLOT0
                     * deviceId-SLOT1
                     *
                     * Portanto o Agent confirma que a tarefa
                     * pertence exatamente ao SIM indicado.
                     */

                    val simIdLocal =
                        "${deviceId}-SLOT${simDaTarefa.slotIndex}"

                    if (
                        simIdLocal !=
                        tarefa.simId
                    ) {

                        atualizarNotificacao(
                            "Tarefa ${tarefa.id}: simId incompatível. Esperado ${tarefa.simId}, encontrado $simIdLocal."
                        )

                        agendarProximaVerificacao()
                        return@thread
                    }

                    /*
                     * Tipos de tarefa conhecidos. Qualquer outro tipo é recusado
                     * antes do claim: o Agent nunca executa o que não reconhece.
                     */
                    val tarefaDeSaldo =
                        tarefa.tipo == TransferenciaSaldo.TIPO_TAREFA

                    if (!tarefaDeSaldo && tarefa.tipo != "TRANSFERENCIA_INTERNET") {
                        atualizarNotificacao(
                            "Tarefa ${tarefa.id} com tipo desconhecido (${tarefa.tipo}). Atualize o Agent. Nada foi executado."
                        )
                        agendarProximaVerificacao()
                        return@thread
                    }

                    if (tarefaDeSaldo && tarefa.valorSaldoMT !in 1..20000) {
                        atualizarNotificacao(
                            "Tarefa de saldo ${tarefa.id} com valor inválido (${tarefa.valorSaldoMT}). Nada foi executado."
                        )
                        agendarProximaVerificacao()
                        return@thread
                    }

                    /*
                     * Não procurar outro Vodacom.
                     *
                     * Não trocar de slot.
                     *
                     * Não escolher SIM por conta própria.
                     */

                    inicioTarefaMs =
                        System.currentTimeMillis()

                    executandoTarefa =
                        true

                    atualizarNotificacao(
                        "Tarefa recebida — SIM ${simDaTarefa.slotIndex + 1}. A confirmar execução..."
                    )

                    val inicio =
                        BackendClient.iniciarTarefa(
                            baseUrl =
                                servidor,

                            apiKey =
                                apiKey,

                            deviceId =
                                deviceId,

                            taskId =
                                tarefa.id
                        )

                    when (inicio) {

                        is BackendClient.Resultado.Erro -> {

                            executandoTarefa =
                                false

                            atualizarNotificacao(
                                "Tarefa não iniciada: ${inicio.mensagem}"
                            )

                            agendarProximaVerificacao()
                        }

                        is BackendClient.Resultado.Sucesso -> {

                            val claim =
                                inicio.valor

                            /*
                             * O Backend confirma novamente o SIM
                             * no momento do claim.
                             *
                             * Se houver divergência, não executamos.
                             */

                            if (claim.idempotente) {
                                // Nunca repetir USSD com um claim já existente. O Backend
                                // da Fase 1 também recusa devolver claims antigos para reexecução.
                                executandoTarefa = false
                                atualizarNotificacao(
                                    "Tarefa ${tarefa.id} já reclamada anteriormente. Execução automática bloqueada para evitar transferência duplicada."
                                )
                                agendarProximaVerificacao()
                                return@thread
                            }

                            if (
                                claim.simId != tarefa.simId ||
                                claim.simSlot != tarefa.simSlot ||
                                claim.subscriptionId != tarefa.subscriptionId ||
                                claim.claimToken.isBlank()
                            ) {

                                executandoTarefa =
                                    false

                                atualizarNotificacao(
                                    "Claim recusado localmente: SIM devolvido pelo Backend não corresponde à tarefa."
                                )

                                agendarProximaVerificacao()
                                return@thread
                            }

                            val simAtualConfirmado = SimManager
                                .listarSimsAtivos(this)
                                .firstOrNull {
                                    it.slotIndex == tarefa.simSlot &&
                                        it.subscriptionId == tarefa.subscriptionId
                                }

                            if (simAtualConfirmado == null || !SimManager.pareceVodacom(simAtualConfirmado)) {
                                executandoTarefa = false
                                atualizarNotificacao(
                                    "Execução bloqueada depois do claim: o SIM físico/subscriptionId mudou. A tarefa ficará para revisão, sem escolher outro SIM."
                                )
                                agendarProximaVerificacao()
                                return@thread
                            }

                            val aoTerminarTudoDaTarefa: () -> Unit = {

                                executandoTarefa =
                                    false
                                AgentUiStatus.taskStatus(this, "Executor disponível; próxima verificação agendada.")

                                atualizarNotificacao(
                                    "Ursinho X Automation ativo — a verificar tarefas..."
                                )

                                agendarProximaVerificacao()

                                agendarProximaTelemetria()
                            }

                            if (tarefaDeSaldo) {
                                AgentUiStatus.taskStatus(this, "A executar transferência de saldo: ${tarefa.valorSaldoMT} MT para ${tarefa.destino}.")

                                atualizarNotificacao(
                                    "EXECUTANDO — ${tarefa.valorSaldoMT} MT de saldo → ${tarefa.destino} (SIM ${simAtualConfirmado.slotIndex + 1})"
                                )

                                executarTarefaSaldo(
                                    servidor =
                                        servidor,

                                    apiKey =
                                        apiKey,

                                    deviceId =
                                        deviceId,

                                    tarefa =
                                        tarefa,

                                    claimToken =
                                        claim.claimToken,

                                    aoTerminarTudo =
                                        aoTerminarTudoDaTarefa
                                )

                            } else {
                                AgentUiStatus.taskStatus(this, "A executar Internet: ${tarefa.megas} MB para ${tarefa.destino}.")

                                atualizarNotificacao(
                                    "EXECUTANDO — ${tarefa.megas}MB → ${tarefa.destino} (SIM ${simAtualConfirmado.slotIndex + 1})"
                                )

                                executarTarefaCompleta(
                                    servidor =
                                        servidor,

                                    apiKey =
                                        apiKey,

                                    deviceId =
                                        deviceId,

                                    tarefa =
                                        tarefa,

                                    claimToken =
                                        claim.claimToken,

                                    aoTerminarTudo =
                                        aoTerminarTudoDaTarefa
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    /* ============================================================
       EXECUÇÃO REAL
    ============================================================ */

    /**
     * Lê a quota depois da transferência. Se a leitura falhar ou ainda for igual à de
     * antes (a operadora demora a atualizar), espera e lê de novo, até 4 vezes.
     * A decisão continua a ser do Backend.
     */
    private fun lerSaldoDepois(
        sim: SimInfo,
        saldoAntes: Int,
        tentativa: Int,
        aoTerminar: (Int?) -> Unit
    ) {
        UssdOperacoes.consultarSaldo(
            this,
            sim,
            preservarHistorico = true
        ) { saldo ->

            val semMudanca =
                saldo == null || saldo == saldoAntes

            if (
                !semMudanca ||
                tentativa >= MAX_LEITURAS_DEPOIS ||
                !servicoAtivo
            ) {
                aoTerminar(saldo)
                return@consultarSaldo
            }

            atualizarNotificacao(
                "Saldo ainda igual ao de antes. A reler daqui a ${ESPERA_RELEITURA_MS / 1000}s (leitura ${tentativa + 1}/$MAX_LEITURAS_DEPOIS)..."
            )

            handler.postDelayed(
                {
                    lerSaldoDepois(
                        sim,
                        saldoAntes,
                        tentativa + 1,
                        aoTerminar
                    )
                },
                ESPERA_RELEITURA_MS
            )
        }
    }

    /**
     * Transferência de saldo (crédito): *111# → 11 → 4 → "valor número".
     *
     * Não há leitura de quota de internet antes/depois: o resultado é decidido pelo
     * Backend a partir do texto final da Vodacom (valor e número têm de coincidir com
     * o pedido). O Agent fecha o ecrã final com o botão OK e envia o registo completo.
     */
    private fun executarTarefaSaldo(
        servidor: String,
        apiKey: String,
        deviceId: String,
        tarefa: BackendClient.Tarefa,
        claimToken: String,
        aoTerminarTudo: () -> Unit
    ) {

        val simAtual = SimManager
            .listarSimsAtivos(this)
            .firstOrNull {
                it.slotIndex == tarefa.simSlot &&
                    it.subscriptionId == tarefa.subscriptionId
            }

        if (
            simAtual == null ||
            !SimManager.pareceVodacom(simAtual) ||
            "${deviceId}-SLOT${simAtual.slotIndex}" != tarefa.simId
        ) {
            atualizarNotificacao(
                "Envio de saldo cancelado: a subscrição Vodacom selecionada pelo Backend mudou ou já não está ativa."
            )
            aoTerminarTudo()
            return
        }

        // Novo fluxo: só ficam no registo as evidências desta tarefa.
        UssdRoteiro.limparHistorico()

        TransferenciaSaldo.executar(
            this,
            simAtual,
            tarefa.valorSaldoMT,
            tarefa.destino
        ) {

            handler.postDelayed(aposSaldo@{

                if (!servicoAtivo) {

                    aoTerminarTudo()
                    return@aposSaldo
                }

                val logCompleto =
                    UssdRoteiro
                        .obterHistorico()
                        .joinToString(
                            "\n"
                        )

                // A decisão é do Backend; aqui só se envia a classificação da rede.
                val sucessoRedeReportado =
                    UssdResultadoClassifier.classificar(logCompleto)

                atualizarNotificacao(
                    "Envio de saldo terminado. A enviar o registo ao Backend para validação..."
                )

                thread {

                    val resultado =
                        BackendClient.enviarResultado(
                            baseUrl =
                                servidor,

                            apiKey =
                                apiKey,

                            deviceId =
                                deviceId,

                            taskId =
                                tarefa.id,

                            claimToken =
                                claimToken,

                            simId =
                                tarefa.simId,

                            simSlot =
                                tarefa.simSlot,

                            subscriptionId =
                                simAtual.subscriptionId,

                            saldoAntesMB =
                                null,

                            saldoDepoisMB =
                                null,

                            sucessoRedeReportado =
                                sucessoRedeReportado,

                            logBruto =
                                logCompleto
                        )

                    handler.post {

                        when (resultado) {

                            is BackendClient.Resultado.Sucesso -> {

                                atualizarNotificacao(
                                    "Resultado do envio de saldo enviado ao Backend."
                                )
                            }

                            is BackendClient.Resultado.Erro -> {

                                atualizarNotificacao(
                                    "Falha ao enviar o resultado do envio de saldo: ${resultado.mensagem}"
                                )
                            }
                        }

                        aoTerminarTudo()
                    }
                }

            }, ESPERA_USSD_MS)
        }
    }

    private fun executarTarefaCompleta(
        servidor: String,
        apiKey: String,
        deviceId: String,
        tarefa: BackendClient.Tarefa,
        claimToken: String,
        aoTerminarTudo: () -> Unit
    ) {

        /*
         * Confirmar novamente que o SIM físico continua
         * sendo exatamente o SIM selecionado pelo Backend.
         */

        val simAtual = SimManager
            .listarSimsAtivos(this)
            .firstOrNull {
                it.slotIndex == tarefa.simSlot &&
                    it.subscriptionId == tarefa.subscriptionId
            }

        if (simAtual == null || !SimManager.pareceVodacom(simAtual)) {
            atualizarNotificacao(
                "Execução cancelada: a subscrição Vodacom selecionada pelo Backend já não está ativa."
            )
            aoTerminarTudo()
            return
        }

        val simIdLocal =
            "${deviceId}-SLOT${simAtual.slotIndex}"

        if (
            simIdLocal != tarefa.simId ||
            simAtual.subscriptionId != tarefa.subscriptionId
        ) {

            atualizarNotificacao(
                "Execução cancelada: identidade do SIM mudou."
            )

            aoTerminarTudo()
            return
        }

        if (
            simAtual.slotIndex !=
            tarefa.simSlot
        ) {

            atualizarNotificacao(
                "Execução cancelada: slot do SIM não corresponde à tarefa."
            )

            aoTerminarTudo()
            return
        }

        /*
         * 1. SALDO ANTES
         */

        atualizarNotificacao(
            "SIM ${simAtual.slotIndex + 1} — a consultar quota mensal transferível ANTES..."
        )

        // Começar um novo fluxo e preservar desde já apenas as evidências desta tarefa.
        UssdRoteiro.limparHistorico()
        UssdOperacoes.consultarSaldo(
            this,
            simAtual,
            preservarHistorico = true
        ) { saldoAntes ->

            handler.postDelayed(aposLeituraSaldo@{

                if (!servicoAtivo) {

                    aoTerminarTudo()
                    return@aposLeituraSaldo
                }

                if (saldoAntes == null) {
                    // Sem saldo inicial não existe evidência mínima para autorizar
                    // a transferência. O claim já foi obtido, por isso reportamos
                    // a ausência de evidência e deixamos a operação em revisão;
                    // nunca tentamos executar USSD às cegas nem repetimos a tarefa.
                    atualizarNotificacao(
                        "Transferência bloqueada: não foi possível ler o saldo antes. A operação será enviada para revisão."
                    )
                    val logSemSaldo = UssdRoteiro.obterHistorico().joinToString("\n")
                    thread {
                        val resultado = BackendClient.enviarResultado(
                            baseUrl = servidor,
                            apiKey = apiKey,
                            deviceId = deviceId,
                            taskId = tarefa.id,
                            claimToken = claimToken,
                            simId = tarefa.simId,
                            simSlot = tarefa.simSlot,
                            subscriptionId = simAtual.subscriptionId,
                            saldoAntesMB = null,
                            saldoDepoisMB = null,
                            sucessoRedeReportado = null,
                            logBruto = logSemSaldo
                        )
                        handler.post {
                            val mensagem = when (resultado) {
                                is BackendClient.Resultado.Sucesso ->
                                    "Execução não iniciada. Falta de saldo antes registada no Backend para revisão."
                                is BackendClient.Resultado.Erro ->
                                    "Execução bloqueada, mas falhou o envio da evidência: ${resultado.mensagem}"
                            }
                            atualizarNotificacao(mensagem)
                            aoTerminarTudo()
                        }
                    }
                    return@aposLeituraSaldo
                }

                atualizarNotificacao(
                    "Quota transferível ANTES: ${saldoAntes}MB — a executar ${tarefa.megas}MB..."
                )

                /*
                 * 2. EXECUÇÃO USSD
                 */

                UssdOperacoes.executarTransferencia(
                    this,
                    simAtual,
                    tarefa.megas,
                    tarefa.destino
                ) {

                    handler.postDelayed(aposTransferencia@{

                        if (!servicoAtivo) {

                            aoTerminarTudo()
                            return@aposTransferencia
                        }

                        /*
                         * 3. SALDO DEPOIS (com releituras se ainda não mudou)
                         */

                        atualizarNotificacao(
                            "SIM ${simAtual.slotIndex + 1} — a consultar quota mensal transferível DEPOIS..."
                        )

                        lerSaldoDepois(
                            simAtual,
                            saldoAntes,
                            1
                        ) { saldoDepois ->

                            val logCompleto =
                                UssdRoteiro
                                    .obterHistorico()
                                    .joinToString(
                                        "\n"
                                    )

                            /*
                             * A rede pode ter apresentado sucesso,
                             * mas a decisão final pertence ao Backend.
                             *
                             * Não assumimos sucesso aqui.
                             */

                            val sucessoRedeReportado =
                                UssdResultadoClassifier.classificar(logCompleto)

                            atualizarNotificacao(
                                when {
                                    saldoDepois != null -> {

                                        val diferenca =
                                            saldoAntes -
                                                saldoDepois

                                        "Quota transferível: ${saldoAntes}MB → ${saldoDepois}MB | diferença ${diferenca}MB"
                                    }

                                    else -> {

                                        "Saldo insuficiente para confirmação automática."
                                    }
                                }
                            )

                            thread {

                                val resultado =
                                    BackendClient.enviarResultado(
                                        baseUrl =
                                            servidor,

                                        apiKey =
                                            apiKey,

                                        deviceId =
                                            deviceId,

                                        taskId =
                                            tarefa.id,

                                        claimToken =
                                            claimToken,

                                        simId =
                                            tarefa.simId,

                                        simSlot =
                                            tarefa.simSlot,

                                        subscriptionId =
                                            simAtual.subscriptionId,

                                        saldoAntesMB =
                                            saldoAntes,

                                        saldoDepoisMB =
                                            saldoDepois,

                                        sucessoRedeReportado =
                                            sucessoRedeReportado,

                                        logBruto =
                                            logCompleto
                                    )

                                handler.post {

                                    when (resultado) {

                                        is BackendClient.Resultado.Sucesso -> {

                                            atualizarNotificacao(
                                                "Resultado enviado ao Backend — validação concluída pelo servidor."
                                            )
                                        }

                                        is BackendClient.Resultado.Erro -> {

                                            atualizarNotificacao(
                                                "Falha ao enviar resultado: ${resultado.mensagem}"
                                            )
                                        }
                                    }

                                    aoTerminarTudo()
                                }
                            }
                        }

                    }, ESPERA_USSD_MS)
                }

            }, ESPERA_USSD_MS)
        }
    }

    /* ============================================================
       TELEMETRIA
    ============================================================ */

    private fun obterPrefsTelemetria() =
        getSharedPreferences(
            TELEMETRIA_PREFS,
            MODE_PRIVATE
        )

    private fun agendarProximaTelemetria() {

        if (!servicoAtivo) {
            return
        }

        if (telemetriaAgendada) {
            return
        }

        if (telemetriaEmExecucao) {
            return
        }

        val prefs =
            obterPrefsTelemetria()

        val ultima =
            prefs.getLong(
                CHAVE_ULTIMA_TELEMETRIA,
                0L
            )

        val agora =
            System.currentTimeMillis()

        val delay =
            if (ultima <= 0L) {

                0L

            } else {

                val decorrido =
                    agora -
                        ultima

                (
                    INTERVALO_TELEMETRIA_MS -
                        decorrido
                ).coerceAtLeast(0L)
            }

        telemetriaAgendada =
            true

        handler.postDelayed({

            telemetriaAgendada =
                false

            executarTelemetriaSePossivel()

        }, delay)
    }

    private fun executarTelemetriaSePossivel() {

        if (!servicoAtivo) {
            return
        }

        if (
            executandoTarefa ||
            telemetriaEmExecucao
        ) {

            handler.postDelayed(
                {
                    executarTelemetriaSePossivel()
                },
                RETENTAR_TELEMETRIA_MS
            )

            return
        }

        if (
            !ConfigStore.configurado(
                this
            )
        ) {

            agendarProximaTelemetria()
            return
        }

        val servidor =
            ConfigStore.servidor(
                this
            )

        val apiKey =
            ConfigStore.apiKey(
                this
            )

        val deviceId =
            ConfigStore.deviceId(
                this
            )

        val simsVodacom =
            SimManager
                .listarSimsAtivos(
                    this
                )
                .filter {
                    SimManager.pareceVodacom(
                        it
                    )
                }
                .sortedBy {
                    it.slotIndex
                }

        if (simsVodacom.isEmpty()) {

            atualizarNotificacao(
                "Telemetria: nenhum SIM Vodacom disponível."
            )

            marcarTelemetriaConcluida()
            return
        }

        telemetriaEmExecucao =
            true

        atualizarNotificacao(
            "Telemetria: consultando SIMs..."
        )

        consultarSimsSequencialmente(
            simsVodacom,
            0,
            servidor,
            apiKey,
            deviceId
        )
    }

    private fun consultarSimsSequencialmente(
        sims: List<SimInfo>,
        indice: Int,
        servidor: String,
        apiKey: String,
        deviceId: String
    ) {
        if (!servicoAtivo) {
            telemetriaEmExecucao = false
            return
        }

        if (indice >= sims.size) {
            telemetriaEmExecucao = false
            marcarTelemetriaConcluida()
            atualizarNotificacao("Telemetria concluída — próxima leitura em 30 min.")
            return
        }

        val sim = sims[indice]
        AgentUiStatus.recordTelemetryAttempt(this, sim.slotIndex)
        atualizarNotificacao("Telemetria SIM ${sim.slotIndex + 1} — a consultar benefícios e saldos...")

        try {
            UssdOperacoes.consultarSaldoDetalhado(this, sim) { leitura ->
                if (!servicoAtivo) {
                    telemetriaEmExecucao = false
                    return@consultarSaldoDetalhado
                }

                val saldoGeral = leitura.saldoGeralMB
                val quotaMensal = leitura.internetTransferivelMB
                val geralTexto = saldoGeral?.let { "${it} MB" } ?: "Sem leitura"
                val mensalTexto = quotaMensal?.let { "${it} MB" } ?: "Não identificada como mensal"

                atualizarNotificacao(
                    "SIM ${sim.slotIndex + 1} — Internet: ${geralTexto}; quota mensal transferível: ${mensalTexto}."
                )

                // Envia null quando uma leitura não está disponível. O Backend
                // conserva a última quota mensal com o timestamp original; não
                // renova a validade de uma leitura antiga nem inventa zero.
                thread {
                    val resultado = BackendClient.enviarStatusSim(
                        baseUrl = servidor,
                        apiKey = apiKey,
                        deviceId = deviceId,
                        slot = sim.slotIndex,
                        operadora = sim.carrierName,
                        internetMB = saldoGeral,
                        subscriptionId = sim.subscriptionId,
                        saldoMT = null,
                        internetTransferivelMB = quotaMensal
                    )

                    handler.post {
                        when (resultado) {
                            is BackendClient.Resultado.Sucesso -> {
                                AgentUiStatus.backendResult(this, true, "Telemetria SIM ${sim.slotIndex + 1} sincronizada")
                                AgentUiStatus.telemetryUploaded(this, sim.slotIndex, saldoGeral, quotaMensal)
                                atualizarNotificacao(
                                    "Telemetria SIM ${sim.slotIndex + 1} enviada. Quota mensal transferível: ${mensalTexto}."
                                )
                            }
                            is BackendClient.Resultado.Erro -> {
                                AgentUiStatus.backendResult(this, false, resultado.mensagem)
                                AgentUiStatus.telemetryFailure(this, sim.slotIndex, "Falha ao enviar telemetria")
                                atualizarNotificacao(
                                    "Telemetria SIM ${sim.slotIndex + 1} — falha ao enviar."
                                )
                            }
                        }

                        handler.postDelayed(
                            {
                                consultarSimsSequencialmente(
                                    sims,
                                    indice + 1,
                                    servidor,
                                    apiKey,
                                    deviceId
                                )
                            },
                            INTERVALO_ENTRE_SIMS_MS
                        )
                    }
                }
            }
        } catch (e: Exception) {
            atualizarNotificacao(
                "Telemetria SIM ${sim.slotIndex + 1} — erro: ${e.message ?: "desconhecido"}"
            )
            handler.postDelayed(
                {
                    consultarSimsSequencialmente(
                        sims,
                        indice + 1,
                        servidor,
                        apiKey,
                        deviceId
                    )
                },
                INTERVALO_ENTRE_SIMS_MS
            )
        }
    }

    private fun marcarTelemetriaConcluida() {

        obterPrefsTelemetria()
            .edit()
            .putLong(
                CHAVE_ULTIMA_TELEMETRIA,
                System.currentTimeMillis()
            )
            .apply()

        telemetriaEmExecucao =
            false

        agendarProximaTelemetria()
    }

    /* ============================================================
       NOTIFICAÇÃO
    ============================================================ */

    private fun criarCanalNotificacao() {

        if (
            Build.VERSION.SDK_INT >=
            Build.VERSION_CODES.O
        ) {

            val canal =
                NotificationChannel(
                    CANAL_ID,
                    "Ursinho X Automation",
                    NotificationManager.IMPORTANCE_LOW
                )

            canal.description =
                "Serviço de automação rodando em segundo plano"

            val manager =
                getSystemService(
                    NotificationManager::class.java
                )

            manager.createNotificationChannel(
                canal
            )
        }
    }

    private fun construirNotificacao(
        texto: String
    ): Notification {

        val intentAbrirApp =
            Intent(
                this,
                MainActivity::class.java
            )

        val pendingIntent =
            PendingIntent.getActivity(
                this,
                0,
                intentAbrirApp,
                PendingIntent.FLAG_IMMUTABLE
            )

        return NotificationCompat.Builder(
            this,
            CANAL_ID
        )
            .setContentTitle(
                "Ursinho X Automation"
            )
            .setContentText(
                texto
            )
            .setSmallIcon(
                R.drawable.ic_agent_notification
            )
            .setContentIntent(
                pendingIntent
            )
            .setOngoing(
                true
            )
            .build()
    }

    private fun atualizarNotificacao(
        texto: String
    ) {

        if (!servicoAtivo) {
            return
        }

        val manager =
            getSystemService(
                NotificationManager::class.java
            )

        manager.notify(
            NOTIF_ID,
            construirNotificacao(
                texto
            )
        )
    }
}
