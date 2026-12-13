package com.ursinhox.automation.agent

/** Apresenta *100# sem confundir saldo geral com quota mensal transferível. */
internal data class ResumoSaldoUi(val estado: String, val detalhes: String)

internal object SaldoLeituraFormatter {
    private val marcadoresResposta = listOf("Ecrã USSD detetado:", "Resposta final da rede:")

    fun formatar(leitura: LeituraSaldo, historico: List<String>): ResumoSaldoUi {
        val internet = leitura.saldoGeralMB?.let { "$it MB" } ?: "Sem leitura numérica"
        val transferivel = leitura.internetTransferivelMB?.let { "$it MB" }
            ?: "Não identificada explicitamente nesta consulta"
        val respostas = historico.mapNotNull(::extrairResposta).distinct()
        val estado = when {
            leitura.saldoGeralMB != null -> "Consulta *100# concluída · Internet: $internet"
            respostas.isNotEmpty() -> "Resposta recebida · Internet não identificada automaticamente"
            else -> "Não foi possível obter uma leitura numérica agora"
        }
        val detalhes = buildString {
            append("SIM consultado: apenas a linha Vodacom seleccionada\n")
            append("Internet total: $internet\n")
            append("Quota mensal transferível: $transferivel\n")
            append("SMS, bónus, crédito e Jackpot mantêm-se como categorias separadas; não são convertidos em MB.\n\n")
            append("Resposta original da operadora (*100#):\n")
            if (respostas.isEmpty()) {
                append("Sem texto USSD capturado. Verifique a janela USSD e a acessibilidade do Android.")
            } else {
                append(respostas.joinToString("\n\n"))
            }
        }
        return ResumoSaldoUi(estado, detalhes)
    }

    private fun extrairResposta(linha: String): String? {
        val marcador = marcadoresResposta.firstOrNull { linha.contains(it) } ?: return null
        val inicio = linha.indexOf(marcador) + marcador.length
        return linha.substring(inicio).trim().takeIf { it.isNotEmpty() }
    }
}
