package agency.eximia.assistant.audio

import android.Manifest
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import androidx.annotation.RequiresPermission
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Captura del micrófono en streaming: PCM16 mono a 16 kHz en cuadros de 20 ms.
 * Usa VOICE_COMMUNICATION para tener cancelación de eco (necesaria para el
 * barge-in: el micrófono no debe oír la voz del propio asistente).
 */
class MicRecorder(private val scope: CoroutineScope) {
    private var record: AudioRecord? = null
    private var job: Job? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null

    val isRunning: Boolean get() = job?.isActive == true

    /** `onFrame(buffer, length, level)` corre en un hilo de IO; no guardes el buffer, se reusa. */
    @RequiresPermission(Manifest.permission.RECORD_AUDIO)
    fun start(onFrame: (ByteArray, Int, Float) -> Unit) {
        if (isRunning) return
        val minBuffer = AudioRecord.getMinBufferSize(
            Pcm.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
        )
        val rec = AudioRecord.Builder()
            .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
            .setAudioFormat(
                AudioFormat.Builder()
                    .setSampleRate(Pcm.SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .build(),
            )
            .setBufferSizeInBytes(maxOf(minBuffer, Pcm.FRAME_BYTES * 10))
            .build()
        if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }
        if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true }
        record = rec
        rec.startRecording()
        job = scope.launch(Dispatchers.IO) {
            val buffer = ByteArray(Pcm.FRAME_BYTES)
            while (isActive) {
                val n = rec.read(buffer, 0, buffer.size)
                if (n > 0) onFrame(buffer, n, Pcm.rms(buffer, n))
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        record?.run {
            runCatching { stop() }
            release()
        }
        record = null
        aec?.release(); aec = null
        ns?.release(); ns = null
    }
}
