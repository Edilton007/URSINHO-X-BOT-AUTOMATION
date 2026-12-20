package com.ursinhox.automation.agent

import android.content.Context

/**
 * Transferência de saldo monetário (crédito) Vodacom.
 *
 * Fluxo confirmado pelo proprietário com prints reais (19/12/2026):
 *   *111#  → "11" (Serviços) → "4" (Transferir Crédito)
 *   → ecrã "Introduz valor ESPACO numero de destino" → "<valor> <número>"
 *   → ecrã final com botão OK:
 *     "A transferencia de credito de 10.0Mt para o numero 258857286555 foi efectuada
 *      com sucesso. Lembramos que o limite de transferencias e 20.000,00MT por dia."
 *     ou "Tens saldo insuficiente para efectuar essa transferencia."
 *
 * Não existe passo de confirmação: depois de enviado "<valor> <número>" a transferência
 * é executada. Por isso a entrada só é enviada quando o ecrã visível pede exactamente
 * "valor espaço número", e o valor e o número vêm da tarefa do Backend.
 * O resultado é decidido pelo Backend a partir do texto final da rede (valor e número
 * têm de coincidir com o pedido); o Agent apenas envia o registo completo.
 */
internal object TransferenciaSaldo {

    const val TIPO_TAREFA = "TRANSFERENCIA_SALDO"

    private val TERMOS_DE_COBRANCA = setOf(
        "taxa", "taxas", "custo", "custos", "fee", "fees", "charge", "charged",
        "cobrar", "cobrado", "cobrada", "debitado", "debitada", "pagar", "pagamento", "payment"
    )

    /** Passos, por ordem. Cada resposta só é enviada se o ecrã visível corresponder. */
    fun roteiro(valor: Int, destino: String): List<UssdRoteiro.Passo> {
        // Valida valor (1 a 20.000) e número Vodacom 84/85; lança IllegalArgumentException se inválido.
        val entrada = VodacomUssdProtocol.entradaTransferenciaSaldo(valor, destino)
        return listOf(
            UssdRoteiro.Passo(
                resposta = VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_PRINCIPAL,
                frasesEsperadas = setOf("servicos"),
                opcaoEsperada = VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_PRINCIPAL
            ),
            UssdRoteiro.Passo(
                resposta = VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_SECUNDARIA,
                frasesEsperadas = setOf("transferir credito"),
                opcaoEsperada = VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_SECUNDARIA
            ),
            UssdRoteiro.Passo(
                resposta = entrada,
                frasesEsperadas = setOf("introduz valor", "valor espaco numero"),
                termosProibidos = TERMOS_DE_COBRANCA
            )
        )
    }

    /**
     * Inicia a sessão USSD no SIM exacto da tarefa. [callback] é chamado quando a sessão
     * termina (resposta final fechada com OK, tempo esgotado ou bloqueio de segurança).
     */
    fun executar(
        context: Context,
        sim: SimInfo,
        valor: Int,
        destino: String,
        callback: () -> Unit
    ) {
        if (!SimManager.pareceVodacom(sim)) {
            UssdRoteiro.registrar("Transferência de saldo bloqueada: apenas SIMs Vodacom.")
            callback()
            return
        }
        if (UssdRoteiro.ativo) {
            UssdRoteiro.registrar("Transferência de saldo recusada: já existe uma sessão USSD em andamento.")
            callback()
            return
        }
        val passos = try {
            roteiro(valor, destino)
        } catch (e: IllegalArgumentException) {
            UssdRoteiro.registrar("Transferência de saldo bloqueada: ${e.message}")
            callback()
            return
        }
        if (!UssdRoteiro.iniciarRoteiro(passos)) {
            callback()
            return
        }
        UssdRoteiro.aoTerminar = callback
        UssdOperacoes.discar(context, sim, VodacomUssdProtocol.CODIGO_TRANSFERENCIA_SALDO)
    }
}
