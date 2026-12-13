package agency.eximia.assistant

import agency.eximia.assistant.audio.BargeInDetector
import agency.eximia.assistant.audio.Pcm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioLogicTest {
    private fun frame(amplitude: Int): ByteArray {
        val b = ByteArray(Pcm.FRAME_BYTES)
        for (i in 0 until b.size / 2) {
            val s = if (i % 2 == 0) amplitude else -amplitude
            b[2 * i] = (s and 0xFF).toByte()
            b[2 * i + 1] = (s shr 8).toByte()
        }
        return b
    }

    @Test fun rmsOfSilenceAndFullScale() {
        assertEquals(0f, Pcm.rms(frame(0)), 0.0001f)
        assertEquals(1f, Pcm.rms(frame(Short.MAX_VALUE.toInt())), 0.001f)
        assertEquals(0.5f, Pcm.rms(frame(Short.MAX_VALUE / 2)), 0.01f)
    }

    @Test fun bargeInNeedsSustainedVoice() {
        val d = BargeInDetector(threshold = 0.06f, minFrames = 6)
        // Un golpe suelto no dispara.
        assertFalse(d.onFrame(0.5f))
        repeat(3) { assertFalse(d.onFrame(0.01f)) }
        // Voz sostenida sí.
        val fired = (1..6).map { d.onFrame(0.2f) }
        assertEquals(listOf(false, false, false, false, false, true), fired)
    }

    @Test fun adaptsToConstantNoise() {
        val d = BargeInDetector(threshold = 0.06f, minFrames = 6, noiseMargin = 2.5f)
        // Ruido de fondo alto pero por debajo del umbral eleva el piso.
        repeat(400) { d.onFrame(0.05f) }
        // Un nivel que antes dispararía (0.1) ahora queda bajo el piso adaptado (≈0.125).
        assertFalse((1..20).any { d.onFrame(0.1f) })
        assertTrue((1..6).any { d.onFrame(0.4f) })
    }
}
