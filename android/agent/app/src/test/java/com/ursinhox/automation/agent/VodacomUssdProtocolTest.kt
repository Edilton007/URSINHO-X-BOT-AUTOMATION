package com.ursinhox.automation.agent

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.LooperMode
import org.robolectric.annotation.Config
import org.robolectric.RobolectricTestRunner
import org.junit.runner.RunWith

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@LooperMode(LooperMode.Mode.PAUSED)
class VodacomUssdProtocolTest {

    @After
    fun limparEstadoRoteiro() {
        UssdRoteiro.aoTerminar = null
        if (UssdRoteiro.ativo) UssdRoteiro.parar()
        UssdRoteiro.limparHistorico()
    }

    @Test
    fun usaCodigoOficialDeConsultaDeSaldos() {
        assertEquals("*100#", VodacomUssdProtocol.CODIGO_CONSULTA_SALDO)
    }

    @Test
    fun usaCodigo111EOpcoes11E4ParaTransferenciaDeSaldoMonetario() {
        assertEquals("*111#", VodacomUssdProtocol.CODIGO_TRANSFERENCIA_SALDO)
        assertEquals("11", VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_PRINCIPAL)
        assertEquals("4", VodacomUssdProtocol.OPCAO_TRANSFERENCIA_SALDO_SECUNDARIA)
    }

    @Test
    fun consultaDeSaldosEATransferenciaMonetariaUsamCodigosDiferentes() {
        assertEquals("*100#", VodacomUssdProtocol.CODIGO_CONSULTA_SALDO)
        assertTrue(VodacomUssdProtocol.CODIGO_CONSULTA_SALDO != VodacomUssdProtocol.CODIGO_TRANSFERENCIA_SALDO)
    }

    @Test
    fun entradaDaTransferenciaMonetariaELevaValorEspacoENumeroLocal() {
        assertEquals("10 857745014", VodacomUssdProtocol.entradaTransferenciaSaldo(10, "857745014"))
        assertEquals("10 857745014", VodacomUssdProtocol.entradaTransferenciaSaldo(10, "258857745014"))
        assertEquals("20000 841234567", VodacomUssdProtocol.entradaTransferenciaSaldo(20000, "+258 84 123 4567"))
    }

    @Test
    fun bloqueiaValorForaDoLimiteDaTransferenciaMonetaria() {
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.entradaTransferenciaSaldo(0, "857745014") }
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.entradaTransferenciaSaldo(20001, "857745014") }
    }

    @Test
    fun bloqueiaDestinoInvalidoNaTransferenciaMonetaria() {
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.entradaTransferenciaSaldo(10, "867745014") }
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.entradaTransferenciaSaldo(10, "85774501") }
    }

    @Test
    fun usaMenuDeTransferencia162ComOpcoes7E2() {
        assertEquals("*162#", VodacomUssdProtocol.CODIGO_TRANSFERENCIA_MEGAS)
        val roteiro = VodacomUssdProtocol.roteiroTransferencia(2048, "258841234567")

        assertEquals(5, roteiro.size)
        assertEquals("7", roteiro[0].resposta)
        assertEquals("2", roteiro[1].resposta)
        assertEquals("2048", roteiro[2].resposta)
        assertEquals("841234567", roteiro[3].resposta)
        assertEquals("1", roteiro[4].resposta)
        assertTrue(roteiro[4].termosObrigatorios.contains("841234567"))
        assertTrue(roteiro[4].gruposTermosAlternativos.contains(setOf("2048 mb", "2048mb")))
    }

    @Test
    fun percorreSequenciaCompleta1627QuantidadeDestinoNaOrdemConfirmada() {
        assertEquals("*162#", VodacomUssdProtocol.CODIGO_TRANSFERENCIA_MEGAS)
        val roteiro = VodacomUssdProtocol.roteiroTransferencia(10240, "258841234567")
        assertTrue(UssdRoteiro.iniciarRoteiro(roteiro))

        assertEquals("7", UssdRoteiro.proximoPasso("1. Consultar saldo  7. Internet  9. Outros serviços"))
        assertEquals("2", UssdRoteiro.proximoPasso("1. Consultar saldo  2. Transferir megas  3. Voltar"))
        assertEquals("10240", UssdRoteiro.proximoPasso("Introduza a quantidade de megabytes que pretende transferir"))
        assertEquals("841234567", UssdRoteiro.proximoPasso("Introduza o número de destino"))
        assertEquals("1", UssdRoteiro.proximoPasso("Transferência de 10240 MB para 841234567. Responde 1 para confirmar."))

        assertTrue(!UssdRoteiro.temProximoPasso())
        UssdRoteiro.parar()
    }

    @Test
    fun selecionaOpcao7ApenasQuandoExisteNoMenuComContextoDeInternet() {
        val passo = VodacomUssdProtocol.roteiroTransferencia(500, "841234567").first()
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(passo)))
        assertEquals("7", UssdRoteiro.proximoPasso("1. Consultar saldo  7. Internet  9. Outros serviços"))
        UssdRoteiro.parar()
    }

    @Test
    fun naoSelecionaOpcao7QuandoOTextoEDeOutroMenu() {
        val passo = VodacomUssdProtocol.roteiroTransferencia(500, "841234567").first()
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(passo)))
        assertEquals(null, UssdRoteiro.proximoPasso("1. Consultar saldo  7. Saldo  9. Outros serviços"))
        assertTrue(UssdRoteiro.temProximoPasso())
        UssdRoteiro.parar()
    }

    @Test
    fun selecionaOpcao2ApenasQuandoOItemIndicaTransferencia() {
        val passo = VodacomUssdProtocol.roteiroTransferencia(500, "841234567")[1]
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(passo)))
        assertEquals("2", UssdRoteiro.proximoPasso("1. Consultar saldo  2. Transferir megas  3. Voltar"))
        UssdRoteiro.parar()
    }

    @Test
    fun reconheceTextoRealDaVodacomAoPedirQuantidadeDeMegas() {
        val passo = VodacomUssdProtocol.roteiroTransferencia(500, "841234567")[2]
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(passo)))
        assertEquals(
            "500",
            UssdRoteiro.proximoPasso(
                "Podes transferir megas entre 100mb e 10240mb, até 10X/dia. " +
                    "Os megas transferido são válido por 24h quantos megas pretendes transferir?"
            )
        )
        UssdRoteiro.parar()
    }

    @Test
    fun aceitaLimitesMinimoEMaximoDeUmaTransferencia() {
        assertEquals("100", VodacomUssdProtocol.roteiroTransferencia(100, "841234567")[2].resposta)
        assertEquals("10240", VodacomUssdProtocol.roteiroTransferencia(10240, "851234567")[2].resposta)
    }

    @Test
    fun bloqueiaQuantidadeForaDoIntervaloPermitido() {
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.roteiroTransferencia(99, "841234567") }
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.roteiroTransferencia(10241, "841234567") }
    }

    @Test
    fun bloqueiaDestinoQueNaoSejaVodacom84Ou85() {
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.roteiroTransferencia(100, "861234567") }
        assertThrows(IllegalArgumentException::class.java) { VodacomUssdProtocol.roteiroTransferencia(100, "84123456") }
    }

    @Test
    fun soConfirmaQuandoQuantidadeDestinoEOpcao1EstaoPresentes() {
        val confirmacao = VodacomUssdProtocol.roteiroTransferencia(100, "841234567").last()
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(confirmacao)))
        assertEquals("1", UssdRoteiro.proximoPasso("Transferência de 100 MB para 841234567. Responde 1 para confirmar."))
        UssdRoteiro.parar()
    }

    @Test
    fun bloqueiaConfirmacaoQuandoNumeroOuQuantidadeNaoCorrespondem() {
        val confirmacao = VodacomUssdProtocol.roteiroTransferencia(100, "841234567").last()
        assertTrue(UssdRoteiro.iniciarRoteiro(listOf(confirmacao)))
        org.junit.Assert.assertNull(
            UssdRoteiro.proximoPasso("Transferência de 500 MB para 841234567. Responde 1 para confirmar.")
        )
        assertTrue(UssdRoteiro.temProximoPasso())
        UssdRoteiro.parar()
    }
}