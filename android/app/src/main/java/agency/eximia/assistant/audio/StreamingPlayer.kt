package agency.eximia.assistant.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reproduce la voz del asistente conforme llega (PCM16 mono). `stop()` corta
 * en seco y descarta lo pendiente: es lo que hace el barge-in.
 */
class StreamingPlayer(private val sampleRate: Int = Pcm.SAMPLE_RATE) {
    private val queue = LinkedBlockingQueue<ByteArray>()
    private val running = AtomicBoolean(false)
    private var track: AudioTrack? = null
    private var thread: Thread? = null

    @Volatile var isPlaying: Boolean = false
        private set

    fun start() {
        if (running.getAndSet(true)) return
        val minBuffer = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val t = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setSampleRate(sampleRate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .build(),
            )
            .setBufferSizeInBytes(minBuffer * 2)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
            .build()
        track = t
        t.play()
        thread = Thread({
            while (running.get()) {
                val chunk = runCatching { queue.poll(200, java.util.concurrent.TimeUnit.MILLISECONDS) }.getOrNull()
                if (chunk == null) {
                    isPlaying = false
                    continue
                }
                isPlaying = true
                t.write(chunk, 0, chunk.size, AudioTrack.WRITE_BLOCKING)
            }
        }, "assistant-voice").apply { start() }
    }

    fun enqueue(pcm: ByteArray) {
        if (!running.get()) start()
        queue.offer(pcm)
        isPlaying = true
    }

    /** Barge-in: calla ya y descarta lo pendiente. */
    fun stop() {
        queue.clear()
        track?.run {
            runCatching {
                pause()
                flush()
                play()
            }
        }
        isPlaying = false
    }

    fun release() {
        running.set(false)
        queue.clear()
        thread?.join(500)
        thread = null
        track?.run {
            runCatching { stop() }
            release()
        }
        track = null
        isPlaying = false
    }
}
