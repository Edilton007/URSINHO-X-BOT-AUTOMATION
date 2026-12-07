package com.ursinhox.automation.agent

/**
 * Protocolo USSD Vodacom informado pelo responsável operacional.
 * Consulta de saldos: *100# (Internet/MB, SMS, bónus, crédito e Jackpot).
 * Transferência de Internet: *162# → 7 → 2 → quantidade → destino.
 * Transferência de saldo monetário: *111# → 11 → 4 → "valor número" (um só
 * texto, com espaço; o número pode levar ou não o 258).
 *
 * A confirmação final só é enviada quando a rede apresenta explicitamente
 * a quantidade e o número de destino desta tarefa.
 */
internal object VodacomUssdProtocol {
    const val CODIGO_CONSULTA_SALDO = "*100#"
    const val CODIGO_TRANSFERENCIA_MEGAS = "*162#"

    // Transferência de saldo monetário é um fluxo separado, confirmado pelo
    // proprietário: *111# → 11 → 4 → "valor número". Os textos dos ecrãs ainda não
    // foram observados e, por isso, o fluxo não é automatizado.
    const val CODIGO_TRANSFERENCIA_SALDO = "*111#"
    const val OPCAO_TRANSFERENCIA_SALDO_PRINCIPAL = "11"
    const val OPCAO_TRANSFERENCIA_SALDO_SECUNDARIA = "4"
    const val LIMITE_DIARIO_TRANSFERENCIA_SALDO = 20000

    /** Entrada pedida pela rede depois da opção 4: valor, espaço e número local. */
    fun entradaTransferenciaSaldo(valor: Int, destino: String): String {
        require(valor in 1..LIMITE_DIARIO_TRANSFERENCIA_SALDO) {
            "O valor deve estar entre 1 e 20.000."
        }
        val digitos = destino.filter(Char::isDigit)
        val destinoLocal = if (digitos.startsWith("258") && digitos.length == 12) digitos.drop(3) else digitos
        require(Regex("^(84|85)\\d{7}$").matches(destinoLocal)) {
            "O destino deve ser um número Vodacom válido (84/85)."
        }
        return "$valor $destinoLocal"
    }

    fun roteiroTransferencia(megas: Int, destino: String): List<UssdRoteiro.Passo> {
        require(megas in 100..10240) {
            "A transferência deve ter entre 100 MB e 10.240 MB."
        }
        val destinoLocal = destino.filter(Char::isDigit).let {
            if (it.startsWith("258") && it.length == 12) it.drop(3) else it
        }
        require(Regex("^(84|85)\\d{7}$").matches(destinoLocal)) {
            "O destino deve ser um número Vodacom válido (84/85)."
        }
        val quantidade = megas.toString()

        return listOf(
            UssdRoteiro.Passo(
                resposta = "7",
                gruposTermosAlternativos = listOf(
                    setOf("internet", "dados", "megas", "transferir", "transferencia")
                ),
                opcaoEsperada = "7"
            ),
            UssdRoteiro.Passo(
                resposta = "2",
                gruposTermosAlternativos = listOf(
                    setOf("transferir", "transferencia", "transfer")
                ),
                opcaoEsperada = "2"
            ),
            UssdRoteiro.Passo(
                quantidade,
                setOf("quantidade de megabytes", "quantidade em mb", "quantos mb", "quantos megas", "quantos megabytes", "pretendes transferir", "amount in mb")
            ),
            UssdRoteiro.Passo(
                destinoLocal,
                setOf(
                    "numero de destino",
                    "numero do destinatario",
                    "introduza o numero",
                    "destinatario",
                    "recipient",
                    "destination number"
                )
            ),
            UssdRoteiro.Passo(
                "1",
                setOf(
                    "1 para confirmar",
                    "1. confirmar",
                    "1 - confirmar",
                    "1 confirmar",
                    "press 1 to confirm",
                    "reply 1 to confirm"
                ),
                termosObrigatorios = setOf(destinoLocal),
                gruposTermosAlternativos = listOf(
                    setOf("$quantidade mb", "${quantidade}mb"),
                    setOf("transferir", "transferencia", "transfer")
                ),
                termosProibidos = setOf(
                    "taxa", "taxas", "custo", "custos", "fee", "fees",
                    "charge", "charged", "cobrar", "cobrado", "cobrada",
                    "debitado", "debitada", "sera debitado", "serao debitados",
                    "pagar", "pagamento", "payment"
                )
            )
        )
    }
}
