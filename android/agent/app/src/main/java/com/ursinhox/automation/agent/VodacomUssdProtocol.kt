package com.ursinhox.automation.agent

/**
 * Protocolo USSD Vodacom informado pelo responsável operacional.
 * Consulta de saldos: *100# (Internet/MB, SMS, bónus, crédito e Jackpot).
 * Transferência de Internet: *162# → 7 → 2 → quantidade → destino.
 *
 * A confirmação final só é enviada quando a rede apresenta explicitamente
 * a quantidade e o número de destino desta tarefa.
 */
internal object VodacomUssdProtocol {
    const val CODIGO_CONSULTA_SALDO = "*100#"
    const val CODIGO_TRANSFERENCIA_MEGAS = "*162#"

    // Transferência de saldo monetário é um fluxo separado.
    // O código confirmado é *100# → 11 → 4. Os passos seguintes ainda
    // não estão especificados e, por isso, não são automatizados.
    const val CODIGO_TRANSFERENCIA_SALDO = "*100#"
    const val OPCAO_TRANSFERENCIA_SALDO_PRINCIPAL = "11"
    const val OPCAO_TRANSFERENCIA_SALDO_SECUNDARIA = "4"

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