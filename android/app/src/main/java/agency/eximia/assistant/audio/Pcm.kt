package agency.eximia.assistant.audio

import kotlin.math.sqrt

object Pcm {
    const val SAMPLE_RATE = 16_000
    /** 20 ms de audio mono PCM16 a 16 kHz. */
    const val FRAME_BYTES = SAMPLE_RATE / 50 * 2

    /** Nivel RMS normalizado (0..1) de un buffer PCM16 little-endian. */
    fun rms(buffer: ByteArray, length: Int = buffer.size): Float {
        val samples = length / 2
        if (samples == 0) return 0f
        var sum = 0.0
        for (i in 0 until samples) {
            val lo = buffer[2 * i].toInt() and 0xFF
            val hi = buffer[2 * i + 1].toInt()
            val s = (hi shl 8) or lo
            sum += s.toDouble() * s
        }
        return (sqrt(sum / samples) / Short.MAX_VALUE).toFloat()
    }
}
