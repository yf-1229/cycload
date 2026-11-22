package jp.cycload.navapp

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import java.util.Locale

/**
 * Everything the rider hears (design spec §6.2, §7.2).
 *
 * Voice is the OS `TextToSpeech` engine in ja-JP and nothing else: no external
 * TTS service, per §14. When the device has no Japanese voice the app does not
 * go silent — it falls back to a beep plus a vibration, and reports
 * 「音声なし」 to the UI, because a rider who cannot see the screen would
 * otherwise get no warning at all that the guidance had no audio.
 *
 * Speech is ducked, not stopped: `GAIN_TRANSIENT_MAY_DUCK` lowers the music
 * playing on the headphones for the length of the announcement instead of
 * cutting it, which is what keeps the prompt audible over wind without the
 * music restarting after every turn.
 */
class NavVoice(context: Context) {
    enum class Mode { VOICE, BEEP }

    private val context = context.applicationContext
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var engine: TextToSpeech? = null
    private var ready = false

    var mode: Mode = Mode.VOICE
        private set

    private val audioAttributes: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    private val focusRequest: AudioFocusRequest =
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(audioAttributes)
            .setWillPauseWhenDucked(false)
            .build()

    // Created on demand: ToneGenerator allocates an audio track, and the voice
    // path never needs one.
    private var toneGenerator: ToneGenerator? = null

    fun start() {
        if (engine != null) return
        engine = TextToSpeech(context) { status -> onInitialised(status) }
    }

    private fun onInitialised(status: Int) {
        val engine = engine ?: return
        if (status != TextToSpeech.SUCCESS) {
            useBeepFallback()
            return
        }
        val language = runCatching { engine.setLanguage(Locale.JAPANESE) }.getOrDefault(TextToSpeech.LANG_NOT_SUPPORTED)
        if (language == TextToSpeech.LANG_MISSING_DATA || language == TextToSpeech.LANG_NOT_SUPPORTED) {
            useBeepFallback()
            return
        }
        engine.setAudioAttributes(audioAttributes)
        engine.setSpeechRate(1.0f)
        ready = true
        mode = Mode.VOICE
        NavSession.setVoiceAvailable(true)
    }

    private fun useBeepFallback() {
        ready = false
        mode = Mode.BEEP
        NavSession.setVoiceAvailable(false)
    }

    /** Speaks (or beeps) one guidance line. Called at most three times per turn. */
    fun announce(text: String) {
        if (mode == Mode.VOICE && ready) {
            runCatching { audioManager.requestAudioFocus(focusRequest) }
            val utteranceId = "cycload-${System.currentTimeMillis()}"
            val spoken = runCatching {
                engine?.speak(text, TextToSpeech.QUEUE_ADD, null, utteranceId)
            }.getOrNull()
            if (spoken != TextToSpeech.SUCCESS) beepAndVibrate()
        } else {
            beepAndVibrate()
        }
    }

    fun beepAndVibrate() {
        vibrate()
        val tone = toneGenerator ?: runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 80) }
            .getOrNull()
            ?.also { toneGenerator = it }
        runCatching { tone?.startTone(ToneGenerator.TONE_PROP_ACK, 250) }
    }

    private fun vibrate() {
        val vibrator = vibrator() ?: return
        if (!vibrator.hasVibrator()) return
        // minSdk is 26, so the waveform effect is always available; the
        // pre-O long-array call would be dead code.
        runCatching { vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 180, 120, 180), -1)) }
    }

    private fun vibrator(): Vibrator? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }

    fun release() {
        runCatching { engine?.stop() }
        runCatching { engine?.shutdown() }
        engine = null
        ready = false
        runCatching { toneGenerator?.release() }
        toneGenerator = null
        runCatching { audioManager.abandonAudioFocusRequest(focusRequest) }
    }
}
