package com.ursinhox.automation.agent

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SaldoLeituraFormatterTest {
    @Test fun mostraSaldoGeralMesmoSemQuotaTransferivelIdentificada() {
        val resumo = SaldoLeituraFormatter.formatar(
            LeituraSaldo(saldoGeralMB = 1536, internetTransferivelMB = null),
            listOf("Ecrã USSD detetado:\nInternet: 1,5 GB")
        )
        assertTrue(resumo.estado.contains("1536 MB"))
        assertTrue(resumo.detalhes.contains("Internet total: 1536 MB"))
        assertTrue(resumo.detalhes.contains("Não identificada explicitamente"))
    }

    @Test fun naoCopiaQuotaTransferivelParaSaldoGeral() {
        val resumo = SaldoLeituraFormatter.formatar(
            LeituraSaldo(saldoGeralMB = null, internetTransferivelMB = 750),
            emptyList()
        )
        assertTrue(resumo.detalhes.contains("Internet total: Sem leitura numérica"))
        assertTrue(resumo.detalhes.contains("Quota mensal transferível: 750 MB"))
    }

    @Test fun preservaRespostaOriginalComCategoriasSeparadas() {
        val resumo = SaldoLeituraFormatter.formatar(
            LeituraSaldo(saldoGeralMB = 500, internetTransferivelMB = null),
            listOf("Ecrã USSD detetado:\nInternet: 500 MB\nSMS: 100\nBónus: 20 MB\nJackpot: 5 MT")
        )
        assertTrue(resumo.detalhes.contains("SMS: 100"))
        assertTrue(resumo.detalhes.contains("Bónus: 20 MB"))
        assertTrue(resumo.detalhes.contains("Jackpot: 5 MT"))
        assertTrue(resumo.detalhes.contains("não são convertidos em MB"))
    }

    @Test fun ignoraLinhasDeRegistoQueNaoSaoRespostaUssd() {
        val resumo = SaldoLeituraFormatter.formatar(
            LeituraSaldo(null, null),
            listOf("Backend ligado", "Falha de rede", "UssdAccessibility interrompido")
        )
        assertTrue(resumo.detalhes.contains("Sem texto USSD capturado"))
        assertFalse(resumo.detalhes.contains("Backend ligado"))
    }
}
