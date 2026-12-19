package com.ursinhox.automation.agent

import java.text.Normalizer
import java.util.Locale

/**
 * Classifica apenas diálogos USSD que podem ser fechados sem aceitar uma
 * operação. Esta decisão nunca declara uma transferência como concluída.
 */
internal object UssdDialogClassifier {

    fun deveFecharComOk(texto: String): Boolean {
        val normalizado = normalizar(texto)
        if (normalizado.isBlank()) return false

        // Nunca fechar automaticamente um diálogo cujo OK possa avançar,
        // aceitar, comprar, pagar, subscrever ou confirmar uma operação.
        // Esta verificação vem antes da classificação de resultado final para
        // que qualquer pedido de decisão continue bloqueado.
        val exigeDecisao = listOf(
            "confirm", "confirmation", "para continuar", "continuar para",
            "continue", "proceed", "pretende", "deseja",
            "aceitar", "aceita", "accept", "comprar", "adquirir", "buy", "purchase",
            "subscrever", "subscription", "assinar", "pagar", "pagamento", "pay",
            "payment", "sera debitado", "serao debitados", "charged", "charge",
            "custo", "taxa", "fee", "cost", "cobrado", "cobrada", "transferir agora",
            "introduza", "digite", "responda", "selecione", "escolha",
            "press 1", "reply with", "enter the", "select", "choose", "option", "opcao",
            "retry", "try again", "again", "repeat", "another transfer",
            "transfer again", "tentar novamente", "repetir", "nova transferencia",
            "mais uma transferencia"
        ).any { normalizado.contains(it) }
        if (exigeDecisao) return false

        // Resultados explícitos da rede são informativos: podem ser fechados,
        // mas continuam sujeitos à validação independente do Backend.
        if (ehResultadoTerminal(normalizado)) return true

        // Mensagem promocional específica observada no telefone de teste.
        val avisoPromocionalConhecido =
            normalizado.contains("couldnt guess the best offer") &&
            normalizado.contains("dial now")
        if (avisoPromocionalConhecido) return true

        // Respostas de consulta de saldo/dados sem pedido de decisão.
        val quantidadeDeDados = Regex("""\b\d+(?:[,.]\d+)?\s*(?:mb|gb)\b""")
            .containsMatchIn(normalizado)
        val informacaoDeSaldo =
            ((normalizado.contains("saldo") || normalizado.contains("balance")) &&
                listOf("internet", "dados", "disponivel", "restante", "remaining", "available", "mb", "gb")
                    .any(normalizado::contains)) ||
                ((normalizado.contains("internet") || normalizado.contains("data")) && quantidadeDeDados)
        if (informacaoDeSaldo) return true

        val informacaoDeConsulta = listOf(
            "consulta concluida",
            "consulta efetuada",
            "consulta realizada",
            "consultation completed",
            "request completed"
        ).any(normalizado::contains)

        val informacaoDeDados =
            (normalizado.contains("you have") || normalizado.contains("voce tem")) &&
            listOf("internet", "data", "mb", "gb").any(normalizado::contains)

        val quotaMensalInformativa =
            listOf("mensal", "mensais", "monthly").any(normalizado::contains) &&
                Regex("""\b\d+(?:[,.]\d+)?\s*(?:mb|gb)\b""")
                    .containsMatchIn(normalizado)

        return informacaoDeConsulta || informacaoDeDados || quotaMensalInformativa
    }

    /**
     * Numa consulta *100#, só aceita cancelar uma promoção quando o próprio
     * texto identifica a oferta e existe exactamente uma opção (1 ou 2)
     * cujo rótulo diz explicitamente cancelar/recusar. Nunca adivinha pelo número.
     */
    fun opcaoCancelarPromocaoConsulta(texto: String): String? {
        val normalizado = normalizar(texto)
        val contextoPromocional = listOf("promocao", "oferta", "promotion", "offer")
            .any(normalizado::contains)
        if (!contextoPromocional) return null

        val padrao = Regex(
            """(?:^|\s)([12])\s*[.)\-:]\s*(.*?)(?=(?:\s+[12]\s*[.)\-:])|$)""",
            setOf(RegexOption.DOT_MATCHES_ALL)
        )
        val opcoes = padrao.findAll(normalizado).map { resultado ->
            resultado.groupValues[1] to resultado.groupValues[2]
        }.toList()
        val cancelamentos = opcoes.filter { (_, rotulo) ->
            listOf(
                "cancelar", "cancel", "recusar", "reject", "decline",
                "nao aderir", "no thanks", "nao quero"
            ).any(rotulo::contains)
        }
        return cancelamentos.singleOrNull()?.first
    }

    /**
     * O ecrã seguinte ao cancelamento só pode ser fechado se for informativo.
     * O serviço ainda exige um controlo clicável identificado exactamente como OK.
     */
    fun mensagemSeguraAposCancelarPromocao(texto: String): Boolean {
        val normalizado = normalizar(texto)
        if (normalizado.isBlank()) return false
        val termosDeRisco = listOf(
            "confirmar", "confirmacao", "confirmation", "deseja", "pretende",
            "continuar", "continue", "proceed", "aceitar", "accept",
            "comprar", "purchase", "buy", "pagar", "pagamento", "payment",
            "subscrever", "subscri", "subscription", "assin", "ativ", "activ", "activate",
            "renovar", "renova", "renew", "taxa", "taxas", "custo", "fee", "charged",
            "debit", "cobran", "preco", "valor", "montante", "adesao", "ader",
            "contrat", "plano", "pacote", "transferir agora", "introduza", "digite",
            "responda", "selecione", "option", "opcao", "press 1",
            "reply with", "enter the"
        )
        // Fail-closed: ausência de palavras perigosas não basta. Só fechamos
        // automaticamente mensagens informativas com formulação conhecida.
        val marcadoresInformativosConhecidos = listOf(
            "a sua escolha foi registada",
            "a sua escolha foi registrada",
            "escolha registada",
            "escolha registrada",
            "pedido de cancelamento registado",
            "pedido de cancelamento registrado",
            "cancelamento registado",
            "cancelamento registrado",
            "promocao cancelada",
            "oferta cancelada",
            "promotion cancelled",
            "offer cancelled",
            "your choice has been recorded",
            "your selection has been saved"
        )
        return termosDeRisco.none(normalizado::contains) &&
            marcadoresInformativosConhecidos.any(normalizado::contains)
    }

    /**
     * Indica que a operadora já terminou esta sessão. Não significa sucesso
     * validado: apenas permite encerrar o roteiro local e recolher o saldo final.
     * Inclui as mensagens reais observadas na Vodacom: "Transferiste com sucesso ..."
     * e "Transferência de megas não permitida ..." (que pode aparecer mesmo quando os
     * megas chegam; quem decide é o saldo antes/depois, validado pelo Backend).
     *
     * Transferência de crédito (*111# → 11 → 4), mensagens reais observadas em 19/12/2026:
     *  - "A transferencia de credito de 10.0Mt para o numero 258857286555 foi efectuada
     *    com sucesso. Lembramos que o limite de transferencias e 20.000,00MT por dia."
     *  - "Tens saldo insuficiente para efectuar essa transferencia."
     * Ambas terminam a sessão e só têm o botão OK.
     */
    fun ehResultadoTerminal(texto: String): Boolean {
        val normalizado = normalizar(texto)
        if (normalizado.isBlank()) return false
        if (ehResultadoTerminalDeCredito(normalizado)) return true
        return listOf(
            "transferiste com sucesso",
            "transferencia de megas nao permitida",
            "tranferencia de megas nao permitida",
            "transferencia efetuada com sucesso",
            "transferencia realizada com sucesso",
            "transferencia concluida com sucesso",
            "transferencia nao concluida",
            "nao foi possivel efetuar a transferencia",
            "nao foi possivel concluir a transferencia",
            "transfer failed",
            "transaction failed",
            "transfer successful",
            "transfer completed",
            "insufficient balance",
            "insufficient funds"
        ).any { normalizado.contains(it) }
    }

    /**
     * Resultado final de uma transferência de crédito. Exige a expressão
     * "transferencia de credito" junto de uma conclusão explícita (nas duas
     * grafias, efectuada/efetuada), ou "saldo insuficiente" junto de
     * "transferencia". Qualquer outro texto continua a ser tratado como desconhecido.
     */
    private fun ehResultadoTerminalDeCredito(normalizado: String): Boolean {
        val concluida = normalizado.contains("transferencia de credito") &&
            listOf(
                "efectuada com sucesso", "efetuada com sucesso",
                "realizada com sucesso", "concluida com sucesso"
            ).any(normalizado::contains)
        val saldoInsuficiente = normalizado.contains("saldo insuficiente") &&
            normalizado.contains("transferencia")
        return concluida || saldoInsuficiente
    }

    private fun normalizar(texto: String): String =
        Normalizer.normalize(texto.lowercase(Locale.ROOT), Normalizer.Form.NFD)
            .replace(Regex("\\p{M}+"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
}
