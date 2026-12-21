package com.ursinhox.automation.agent

import android.app.Application
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class AgentRuntimePrefsTest {
    private lateinit var app: Application

    @Before
    fun resetPreferences() {
        app = RuntimeEnvironment.getApplication()
        app.getSharedPreferences("ursinho_agent_runtime", 0)
            .edit()
            .clear()
            .commit()
    }

    @Test
    fun autostartIsOptInAndCanBeDisabled() {
        assertFalse(AgentRuntimePrefs.autoStartEnabled(app))
        AgentRuntimePrefs.setAutoStartEnabled(app, true)
        assertTrue(AgentRuntimePrefs.autoStartEnabled(app))
        AgentRuntimePrefs.setAutoStartEnabled(app, false)
        assertFalse(AgentRuntimePrefs.autoStartEnabled(app))
    }

    @Test
    fun screenOffCpuProtectionIsEnabledByDefaultAndCanBeRead() {
        assertTrue(AgentRuntimePrefs.keepCpuAwakeWithScreenOff(app))
    }

    @Test
    fun powerAndBootErrorsAreStoredSeparately() {
        AgentRuntimePrefs.setBootStartError(app, "boot failure")
        AgentRuntimePrefs.setPowerError(app, "wake lock failure")

        assertTrue(AgentRuntimePrefs.bootStartError(app).contains("boot failure"))
        assertTrue(AgentRuntimePrefs.powerError(app).contains("wake lock failure"))
    }
}
