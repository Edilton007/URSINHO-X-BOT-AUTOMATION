package com.ursinhox.automation.agent

import android.os.Handler
import android.os.Looper
import java.text.Normalizer
import java.util.Locale

/**
 * Guarda respostas USSD previstas. Os roteiros operacionais exigem que o texto
 * visível corresponda ao passo esperado antes de enviar qualquer opção.
 *
 * Uma sessão USSD nunca pode ficar aberta para sempre: se a operadora não
 * responder, um temporizador de segurança encerra-a e o fluxo segue com
 * evidência em falta (o Backend envia a operação para revisão).
 */
object UssdRoteiro {

    private const val TEMPO_MAXIMO_SESSAO_MS = 60_000L

    data class Passo(
        val resposta: String,
        val frasesEsperadas: Set<String> = emptySet(),
        val termosObrigatorios: Set<String> = emptySet(),
        val gruposTermosAlternativos: List<Set<String>> = emptyList(),
        // Palavras de custo/cobrança não autorizadas pela tarefa impedem
        // qualquer confirmação automática no menu da operadora.
        val termosProibidos: Set<String> = emptySet(),
        // Opção numérica exacta apresentada como item de menu (ex.: "8. Internet").
        val opcaoEsperada: String? = null
    )

    @Volatile
    var ativo: Boolean = false
        private set

    @Volatile
    var geracaoSessao: Long = 0L
        private set

    private val fila: ArrayDeque<Passo> = ArrayDeque()
    private val historico = mutableListOf<String>()

    private val principal = Handler(Looper.getMainLooper())
    private var expirador: Runnable? = null

    var aoTerminar: (() -> Unit)? = null

    @Volatile
    var consultaSaldoAtiva: Boolean = false
        private set

    @Volatile
    var aguardaOkAposCancelarPromocao: Boolean = false
        private set

    /** Inicia uma consulta *100# e habilita apenas o tratamento específico da promoção. */
    fun iniciarConsultaSaldo(): Boolean {
        val iniciado = iniciarRoteiro(emptyList())
        if (iniciado) consultaSaldoAtiva = true
        return iniciado
    }

    fun marcarPromocaoCanceladaAguardandoOk() {
        if (consultaSaldoAtiva) aguardaOkAposCancelarPromocao = true
    }

    fun consumirOkAposCancelarPromocao() {
        aguardaOkAposCancelarPromocao = false
    }

    /**
     * Compatibilidade para roteiros internos de diagnóstico antigos.
     * Transferências comerciais devem usar iniciarRoteiro com frases esperadas.
     */
    fun iniciar(passos: List<String>): Boolean =
        iniciarRoteiro(passos.map { Passo(it) })

    fun iniciarRoteiro(passos: List<Passo>): Boolean {
        if (ativo) {
            registrar(
                "AVISO: tentativa de iniciar um novo roteiro enquanto outro ainda " +
                    "estava ativo — recusada, para não corromper a sessão USSD em andamento."
            )
            return false
        }
        fila.clear()
        fila.addAll(passos)
        consultaSaldoAtiva = false
        aguardaOkAposCancelarPromocao = false
        geracaoSessao += 1L
        ativo = true
        agendarExpiracao(geracaoSessao)
        return true
    }

    private fun agendarExpiracao(geracao: Long) {
        expirador?.let { principal.removeCallbacks(it) }
        val tarefa = Runnable {
            if (ativo && geracaoSessao == geracao) {
                registrar(
                    "TEMPO ESGOTADO: a sessão USSD não terminou em ${TEMPO_MAXIMO_SESSAO_MS / 1000} s. " +
                        "Encerrada pelo temporizador de segurança; a operação segue com evidência em falta."
                )
                parar()
            }
        }
        expirador = tarefa
        principal.postDelayed(tarefa, TEMPO_MAXIMO_SESSAO_MS)
    }

    /**
     * Consome a resposta apenas quando o ecrã corresponde ao passo esperado.
     * Roteiros comerciais não aceitam frases vazias nem correspondência aproximada.
     */
    fun proximoPasso(textoPrompt: String): String? {
        val passo = fila.firstOrNull() ?: return null
        if (passo.frasesEsperadas.isNotEmpty() || passo.opcaoEsperada != null) {
            val texto = normalizar(textoPrompt)
            val corresponde = passo.frasesEsperadas.isEmpty() || passo.frasesEsperadas.any { frase ->
                texto.contains(normalizar(frase))
            }
            val opcaoCorresponde = passo.opcaoEsperada?.let { opcao ->
                Regex("(?:^|\\s)${Regex.escape(opcao)}(?:\\s+|[.)\\-:]\\s*)\\S+")
                    .containsMatchIn(texto)
            } ?: true
            val termosPresentes = passo.termosObrigatorios.all { termo ->
                texto.contains(normalizar(termo))
            }
            val gruposPresentes = passo.gruposTermosAlternativos.all { grupo ->
                grupo.any { termo -> texto.contains(normalizar(termo)) }
            }
            val termoProibidoEncontrado = passo.termosProibidos.firstOrNull { termo ->
                texto.contains(normalizar(termo))
            }
            if (!corresponde || !opcaoCorresponde || !termosPresentes || !gruposPresentes || termoProibidoEncontrado != null) {
                val motivo = if (termoProibidoEncontrado != null) {
                    "termo de custo/cobrança não autorizado: ${termoProibidoEncontrado}"
                } else {
                    "opção numerada, frase, destino, quantidade ou contexto em falta"
                }
                registrar(
                    "SEGURANÇA: ecrã USSD recusado (${motivo}). " +
                        "Resposta não enviada; sessão deve ser interrompida para revisão."
                )
                return null
            }
        }
        fila.removeFirst()
        return passo.resposta
    }

    fun temProximoPasso(): Boolean = fila.isNotEmpty()

    fun parar() {
        expirador?.let { principal.removeCallbacks(it) }
        expirador = null
        fila.clear()
        ativo = false
        consultaSaldoAtiva = false
        aguardaOkAposCancelarPromocao = false
        val callback = aoTerminar
        aoTerminar = null
        callback?.invoke()
    }

    fun registrar(linha: String) {
        historico.add(linha)
    }

    fun limparHistorico() {
        historico.clear()
    }

    fun obterHistorico(): List<String> = historico.toList()

    private fun normalizar(texto: String): String =
        Normalizer.normalize(texto.lowercase(Locale.ROOT), Normalizer.Form.NFD)
            .replace(Regex("\\p{M}+"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
}
