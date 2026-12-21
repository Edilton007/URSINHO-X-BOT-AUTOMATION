package com.ursinhox.automation.agent

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UssdDialogClassifierTest {

    @Test
    fun reconheceAvisoPromocionalMostradoPelaOperadora() {
        val texto = "We are very sorry we couldnt guess the best offer for you today! Dial now *109# and get your favorite."
        assertTrue(UssdDialogClassifier.deveFecharComOk(texto))
    }

    @Test
    fun selecionaOpcaoUmQuandoRotuloDaPromocaoDizCancelar() {
        assertEquals(
            "1",
            UssdDialogClassifier.opcaoCancelarPromocaoConsulta(
                "Promoção especial: 1. Cancelar promoção 2. Ver oferta"
            )
        )
    }

    @Test
    fun selecionaOpcaoDoisQuandoRotuloDaPromocaoDizCancelar() {
        assertEquals(
            "2",
            UssdDialogClassifier.opcaoCancelarPromocaoConsulta(
                "Oferta disponível: 1. Aceitar oferta  2. Cancelar"
            )
        )
    }

    @Test
    fun naoAdivinhaOpcaoQuandoMenuNaoExplicitaCancelamento() {
        assertNull(
            UssdDialogClassifier.opcaoCancelarPromocaoConsulta(
                "Promoção: 1. Sim  2. Não"
            )
        )
    }

    @Test
    fun naoTrataMenuComDuasOpcoesDeCancelamentoComoInequivoco() {
        assertNull(
            UssdDialogClassifier.opcaoCancelarPromocaoConsulta(
                "Oferta: 1. Cancelar plano A  2. Cancelar plano B"
            )
        )
    }

    @Test
    fun naoSelecionaCancelarForaDeContextoPromocional() {
        assertNull(
            UssdDialogClassifier.opcaoCancelarPromocaoConsulta(
                "Menu: 1. Cancelar  2. Continuar"
            )
        )
    }

    @Test
    fun aceitaMensagemInformativaAposCancelamentoMasBloqueiaCompraECobranca() {
        assertTrue(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "A sua escolha foi registada. Prima OK."
            )
        )
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "Oferta ativada. Será debitado 20 MT. Prima OK."
            )
        )
    }

    @Test
    fun bloqueiaMensagemInformativaQueTambemIndicaSubscricaoOuAtivacao() {
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "A sua escolha foi registada, a subscrição está activa. Prima OK."
            )
        )
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "A sua escolha foi registada e a ativação será concluída. Prima OK."
            )
        )
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "A sua escolha foi registada. Será aplicada uma cobrança de 20 MT. Prima OK."
            )
        )
    }

    @Test
    fun naoFechaAutomaticamenteMensagemDesconhecidaDepoisDoCancelamento() {
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "Operação concluída. Prima OK."
            )
        )
        assertFalse(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "Pedido processado com sucesso. Prima OK."
            )
        )
    }

    @Test
    fun fechaApenasMensagemInformativaConhecidaDepoisDoCancelamento() {
        assertTrue(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "A sua escolha foi registada. Prima OK."
            )
        )
        assertTrue(
            UssdDialogClassifier.mensagemSeguraAposCancelarPromocao(
                "Promotion cancelled. Press OK."
            )
        )
    }

    @Test
    fun reconheceMensagemInformativaDeSaldo() {
        assertTrue(
            UssdDialogClassifier.deveFecharComOk(
                "Saldo de Internet disponível: 1,5 GB"
            )
        )
    }

    @Test
    fun reconheceFormatoInternetComQuantidade() {
        assertTrue(UssdDialogClassifier.deveFecharComOk("Internet: 500 MB"))
    }

    @Test
    fun naoFechaResultadoSeTambemPedirOutraConfirmacao() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "Transferência efetuada com sucesso. Deseja comprar outro pacote? Pressione OK para continuar."
            )
        )
    }

    @Test
    fun naoFechaResultadoQueOfereceRepetirTransferencia() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "Transfer successful. Press OK to try again."
            )
        )
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "Transferência concluída. Deseja repetir?"
            )
        )
    }

    @Test
    fun permiteFecharResultadoFinalSemDeclararSucessoNoCliente() {
        assertTrue(
            UssdDialogClassifier.deveFecharComOk(
                "Transferência efetuada com sucesso. Pressione OK."
            )
        )
    }

    @Test
    fun fechaDialogoInformativoComQuotaMensalExplicitamenteIdentificada() {
        assertTrue(
            UssdDialogClassifier.deveFecharComOk(
                "Internet mensal disponível: 500 MB"
            )
        )
    }

    @Test
    fun identificaRespostaTerminalSemConfundirComConclusaoValidada() {
        assertTrue(
            UssdDialogClassifier.ehResultadoTerminal(
                "Transferência efetuada com sucesso."
            )
        )
        assertFalse(
            UssdDialogClassifier.ehResultadoTerminal(
                "Saldo mensal disponível: 500 MB"
            )
        )
    }

    @Test
    fun naoFechaConfirmacaoDeTransferencia() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "Deseja confirmar a transferência de 1 GB? Pressione OK para continuar."
            )
        )
    }

    @Test
    fun naoFechaConfirmacaoDeCompraOuCobranca() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "O pacote custa 50 MT. Pressione OK para comprar."
            )
        )
    }

    @Test
    fun naoFechaDialogoDesconhecido() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "We could not process your request. OK"
            )
        )
    }

    @Test
    fun fechaComOkOSucessoDaTransferenciaDeCreditoComTextoReal() {
        val texto = "A transferencia de credito de 10.0Mt para o numero 258857286555 " +
            "foi efectuada com sucesso. Lembramos que o limite de transferencias e 20.000,00MT por dia."
        assertTrue(UssdDialogClassifier.deveFecharComOk(texto))
        assertTrue(UssdDialogClassifier.ehResultadoTerminal(texto))
    }

    @Test
    fun fechaComOkOErroDeSaldoInsuficienteNaTransferenciaDeCredito() {
        val texto = "Tens saldo insuficiente para efectuar essa transferencia."
        assertTrue(UssdDialogClassifier.deveFecharComOk(texto))
        assertTrue(UssdDialogClassifier.ehResultadoTerminal(texto))
    }

    @Test
    fun naoFechaPedidoDeConfirmacaoDeTransferenciaDeCredito() {
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "Deseja confirmar a transferencia de credito de 10.0Mt para o numero 258857286555? Pressione OK para continuar."
            )
        )
        assertFalse(
            UssdDialogClassifier.deveFecharComOk(
                "A transferencia de credito de 10.0Mt tem taxa de 1.0Mt. Pressione OK para aceitar."
            )
        )
    }

    @Test
    fun saldoInsuficienteSemReferenciaATransferenciaContinuaDesconhecido() {
        assertFalse(UssdDialogClassifier.ehResultadoTerminal("Saldo insuficiente para comprar o pacote."))
    }
}
