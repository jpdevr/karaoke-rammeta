import { PitchDetector } from 'pitchy'
import { decodeAudio, orderedAudioSources } from './media'
import { createScorer, type KaraokeScore, type ReferenceGuide } from './scoring'

export { warmAudio } from './media'
export type { KaraokeScore, ReferenceGuide } from './scoring'

export interface KaraokeSong {
  audioSources: readonly string[]
  guide: () => Promise<ReferenceGuide>
}

export interface KaraokeFrame extends KaraokeScore {
  currentTime: number
  duration: number
  playing: boolean
  micActive: boolean
  microphone: Float32Array
}

interface KaraokeOptions {
  onEnd: (result: KaraokeScore) => void
  onError?: (error: Error) => void
}

export class KaraokeMicrophoneError extends Error {}

const emptyMicrophone = new Float32Array(0)

export function createPreview(
  sources: readonly string[],
  start: number,
  length: number,
  onEnd?: () => void,
) {
  const audio = new Audio()
  audio.preload = 'none'
  let session = 0
  let cutoff = 0

  function stop() {
    session += 1
    window.clearTimeout(cutoff)
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }

  function finish() {
    stop()
    onEnd?.()
  }

  audio.addEventListener('ended', finish)
  audio.addEventListener('timeupdate', () => {
    if (!audio.paused && audio.currentTime >= start + length) finish()
  })

  async function play() {
    stop()
    const active = session

    for (const source of orderedAudioSources(sources)) {
      audio.src = source
      audio.currentTime = start

      try {
        await audio.play()
        if (active === session) cutoff = window.setTimeout(finish, length * 1000)
        return
      } catch {
        if (active !== session) return
      }
    }

    stop()
    throw new Error('Não foi possível tocar a prévia.')
  }

  return { play, stop }
}

async function openMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new KaraokeMicrophoneError('O microfone precisa de uma conexão HTTPS ou localhost.')
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new KaraokeMicrophoneError('Permita o acesso ao microfone para cantar com pontuação.')
    }
    throw new KaraokeMicrophoneError('O navegador não conseguiu acessar o microfone.')
  }
}

function audibleClock(context: AudioContext) {
  const { contextTime, performanceTime } = context.getOutputTimestamp?.() ?? {}
  if (contextTime !== undefined && performanceTime !== undefined && performanceTime > 0) {
    const elapsed = Math.max(0, (performance.now() - performanceTime) / 1000)
    return Math.min(context.currentTime, contextTime + elapsed)
  }

  return context.currentTime - (context.outputLatency || context.baseLatency || 0)
}

export function createKaraoke(song: KaraokeSong, options: KaraokeOptions) {
  let scorer: ReturnType<typeof createScorer> | undefined
  let phase: 'idle' | 'starting' | 'playing' | 'paused' | 'ended' = 'idle'
  let session = 0
  let context: AudioContext | undefined
  let volumeNode: GainNode | undefined
  let buffer: AudioBuffer | undefined
  let source: AudioBufferSourceNode | undefined
  let stream: MediaStream | undefined
  let measure: (() => void) | undefined
  let duration = 0
  let offset = 0
  let startedAt = 0
  let micTimer = 0
  let finishTimer = 0
  let scored = false
  let volume = 1

  function releaseSource() {
    if (!source) return
    source.onended = null
    source.stop()
    source.disconnect()
    source = undefined
  }

  function stopTimers() {
    window.clearInterval(micTimer)
    window.clearTimeout(finishTimer)
  }

  function shutdown() {
    stopTimers()
    releaseSource()
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
    buffer = undefined
    measure = undefined
    volumeNode = undefined
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
    context = undefined
  }

  function stop() {
    session += 1
    phase = 'idle'
    offset = 0
    shutdown()
  }

  function currentTime() {
    if (!context || phase !== 'playing') return offset

    const clock = context.state === 'running' ? audibleClock(context) : context.currentTime
    return Math.min(duration, offset + Math.max(0, clock - startedAt))
  }

  function finish() {
    offset = duration
    phase = 'ended'
    if (scored) scorer?.advance(Infinity)
    const result = getScore()
    shutdown()
    options.onEnd(result)
  }

  function beginPlayback(activeContext: AudioContext, activeBuffer: AudioBuffer, activeVolume: GainNode) {
    const nextSource = activeContext.createBufferSource()
    nextSource.buffer = activeBuffer
    nextSource.connect(activeVolume)
    nextSource.onended = () => {
      // The rendered buffer ends shortly before its final samples leave the speakers.
      const remaining = Math.max(0, duration - currentTime())
      finishTimer = window.setTimeout(finish, remaining * 1000 + 20)
    }

    startedAt = activeContext.currentTime + 0.025
    nextSource.start(startedAt, offset)
    source = nextSource
    phase = 'playing'
    if (measure) micTimer = window.setInterval(measure, 28)
  }

  function setUpMicrophone(activeContext: AudioContext, input: MediaStream, active: number, activeScorer: ReturnType<typeof createScorer>) {
    const track = input.getAudioTracks()[0]
    if (!track || track.readyState !== 'live') throw new KaraokeMicrophoneError('Microfone indisponível.')

    track.addEventListener('ended', () => {
      if (active !== session || (phase !== 'playing' && phase !== 'paused')) return
      stop()
      options.onError?.(new KaraokeMicrophoneError('O microfone foi desconectado durante a música.'))
    }, { once: true })

    const microphone = activeContext.createMediaStreamSource(input)
    const analyser = activeContext.createAnalyser()
    const output = activeContext.createGain()
    output.gain.value = 0
    analyser.fftSize = 2048
    microphone.connect(analyser).connect(output).connect(activeContext.destination)

    const samples = new Float32Array(analyser.fftSize)
    const detector = PitchDetector.forFloat32Array(samples.length)
    const settings = track.getSettings() as MediaTrackSettings & { latency?: number }
    const inputLatency = Math.max(0, Math.min(0.15, settings.latency ?? 0.015))
    const windowCenter = samples.length / (2 * activeContext.sampleRate)
    let microphonePeak = 0.085

    measure = () => {
      if (activeContext.state !== 'running') return
      const time = currentTime()
      const sampleTime = time - inputLatency - windowCenter
      if (sampleTime < 0) return

      analyser.getFloatTimeDomainData(samples)
      let peak = 0
      let energy = 0

      for (const sample of samples) {
        peak = Math.max(peak, Math.abs(sample))
        energy += sample * sample
      }

      const audible = energy / samples.length > 0.000025
      let frequency = 0
      if (audible) {
        const [pitch, clarity] = detector.findPitch(samples, activeContext.sampleRate)
        if (clarity >= 0.6 && pitch >= 60 && pitch <= 1650) frequency = pitch
      }

      microphonePeak = Math.max(0.085, peak, microphonePeak * 0.995)
      activeScorer.record(sampleTime, audible ? peak / microphonePeak : 0, frequency)
      activeScorer.advance(sampleTime)
    }
  }

  async function start(useMicrophone = true) {
    stop()
    phase = 'starting'
    const active = session
    scorer = undefined
    duration = 0
    scored = useMicrophone

    try {
      const activeContext = new AudioContext({ latencyHint: 'interactive' })
      context = activeContext
      const activeVolume = activeContext.createGain()
      activeVolume.gain.value = volume
      activeVolume.connect(activeContext.destination)
      volumeNode = activeVolume
      const ready = activeContext.resume()
      const recorded = useMicrophone && openMicrophone().then((input) => {
        if (active === session) stream = input
        else input.getTracks().forEach((track) => track.stop())
        return input
      })

      const [decoded, input, guide] = await Promise.all([decodeAudio(activeContext, song.audioSources), recorded, song.guide(), ready])
      if (active !== session) return
      scorer = createScorer(guide)
      if (input) setUpMicrophone(activeContext, input, active, scorer)

      buffer = decoded
      duration = decoded.duration
      beginPlayback(activeContext, decoded, activeVolume)
    } catch (error) {
      if (active !== session) return
      stop()
      throw error
    }
  }

  function pause() {
    if (phase !== 'playing') return
    offset = currentTime()
    phase = 'paused'
    stopTimers()
    releaseSource()
    stream?.getAudioTracks().forEach((track) => { track.enabled = false })
  }

  async function resume() {
    if (phase !== 'paused' || !context || !buffer || !volumeNode) return
    const active = session
    await context.resume()
    if (active !== session || phase !== 'paused' || !context || !buffer || !volumeNode) return
    stream?.getAudioTracks().forEach((track) => { track.enabled = true })
    beginPlayback(context, buffer, volumeNode)
  }

  function setVolume(value: number) {
    if (!Number.isFinite(value)) return
    volume = Math.max(0, Math.min(1, value))
    if (context && volumeNode) volumeNode.gain.setTargetAtTime(volume, context.currentTime, 0.018)
  }

  function getScore(): KaraokeScore {
    return scored && scorer ? scorer.result() : { score: null, coverage: 0 }
  }

  function getFrame(): KaraokeFrame {
    const micActive = stream?.getAudioTracks().some((track) => track.enabled && track.readyState === 'live') ?? false
    return {
      ...getScore(),
      currentTime: currentTime(),
      duration,
      playing: phase === 'playing',
      micActive,
      microphone: scorer?.microphone ?? emptyMicrophone,
    }
  }

  return { start, stop, pause, resume, setVolume, getFrame }
}
