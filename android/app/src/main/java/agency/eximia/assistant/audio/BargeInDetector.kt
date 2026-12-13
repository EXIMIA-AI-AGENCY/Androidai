package agency.eximia.assistant.audio

/**
 * Detecta que el usuario empezó a hablar mientras suena la voz del asistente.
 * Trabaja sobre el micrófono con cancelación de eco (fuente VOICE_COMMUNICATION),
 * así que lo que queda es sobre todo la voz del usuario.
 *
 * Dispara cuando el nivel supera `threshold` en `minFrames` cuadros seguidos;
 * el piso de ruido se adapta para no disparar con ruido constante (carro, aire).
 */
class BargeInDetector(
    private val threshold: Float = 0.06f,
    private val minFrames: Int = 6, // ~120 ms con cuadros de 20 ms
    private val noiseMargin: Float = 2.5f,
) {
    private var consecutive = 0
    private var noiseFloor = 0.01f

    fun reset() {
        consecutive = 0
    }

    /** Devuelve true en el cuadro en que se detecta la voz del usuario. */
    fun onFrame(level: Float): Boolean {
        val gate = maxOf(threshold, noiseFloor * noiseMargin)
        if (level > gate) {
            consecutive++
        } else {
            consecutive = 0
            // Promedio lento del ruido de fondo solo con cuadros "silenciosos".
            noiseFloor = noiseFloor * 0.95f + level * 0.05f
        }
        if (consecutive >= minFrames) {
            consecutive = 0
            return true
        }
        return false
    }
}
