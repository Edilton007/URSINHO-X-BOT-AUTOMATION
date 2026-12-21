package com.ursinhox.automation.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class TransferenciaSaldoTest {

    @Test
    fun roteiroSegueOFluxoRealDosPrints() {
        val passos = TransferenciaSaldo.roteiro(10, "857286555")
        // *111#  →  11 (Serviços)  →  4 (Transferir Crédito)  →  "valor número"
        assertEquals(listOf("11", "4", "10 857286555"), passos.map { it.resposta })
        assertEquals("11", passos[0].opcaoEsperada)
        assertEquals("4", passos[1].opcaoEsperada)
        assertTrue(passos[0].frasesEsperadas.contains("servicos"))
        assertTrue(passos[1].frasesEsperadas.contains("transferir credito"))
        assertTrue(passos[2].frasesEsperadas.contains("introduz valor"))
    }

    @Test
    fun numeroComPrefixo258EnviadoSemPrefixo() {
        val passos = TransferenciaSaldo.roteiro(50, "258857286555")
        assertEquals("50 857286555", passos[2].resposta)
    }

    @Test
    fun ultimoPassoRecusaEcraComCobranca() {
        val ultimo = TransferenciaSaldo.roteiro(50, "857286555")[2]
        assertTrue(ultimo.termosProibidos.contains("taxa"))
        assertTrue(ultimo.termosProibidos.contains("fee"))
    }

    @Test
    fun valorForaDoLimiteDaVodacomERecusado() {
        for (valor in listOf(0, -5, 20001)) {
            try {
                TransferenciaSaldo.roteiro(valor, "857286555")
                fail("O valor $valor devia ser recusado.")
            } catch (_: IllegalArgumentException) {
                // esperado
            }
        }
    }

    @Test
    fun numeroForaDeVodacomERecusado() {
        for (numero in listOf("821234567", "85728655", "abc", "")) {
            try {
                TransferenciaSaldo.roteiro(50, numero)
                fail("O número '$numero' devia ser recusado.")
            } catch (_: IllegalArgumentException) {
                // esperado
            }
        }
    }

    @Test
    fun limiteMaximoDeVinteMilMeticaisEAceite() {
        assertEquals("20000 857286555", TransferenciaSaldo.roteiro(20000, "857286555")[2].resposta)
    }
}
