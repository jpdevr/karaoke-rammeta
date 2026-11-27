import { Mic, MicOff, Pause, Play, Volume2 } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { KaraokeFrame } from './audio/engine'
import type { LyricLine, PlayableSong } from './catalog'
import { Stars } from './Stars'

export type PlaybackStatus = 'loading' | 'playing' | 'paused' | 'error'

interface PlayerProps {
  song: PlayableSong
  status: PlaybackStatus
  error: string | null
  microphoneError: boolean
  expectsMicrophone: boolean
  theme: 'light' | 'dark'
  volume: number
  getFrame: () => KaraokeFrame | undefined
  onPause: () => void
  onResume: () => void
  onVolume: (value: number) => void
  onRetry: (microphone: boolean) => void
}

type Readout = { second: number; line: number; word: number; score: number | null; mic: boolean }

const initialReadout: Readout = { second: 0, line: -1, word: -1, score: null, mic: false }

function readLyrics(lines: readonly LyricLine[], time: number) {
  let low = 0
  let high = lines.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (lines[mid].start <= time) low = mid + 1
    else high = mid
  }
  const previous = lines[low - 1]
  if (!previous || time > previous.end + 0.35) return { line: -low - 1, word: -1 }
  const upcomingWord = previous.words.findIndex((word) => word.start > time)
  return { line: low - 1, word: upcomingWord < 0 ? previous.words.length - 1 : upcomingWord - 1 }
}

export function formatTime(seconds: number) {
  const time = Math.max(0, Math.floor(seconds))
  return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`
}

function createWaveRenderer(canvas: HTMLCanvasElement, song: PlayableSong) {
  const context = canvas.getContext('2d')
  if (!context) return

  const css = getComputedStyle(canvas)
  const guideColor = css.getPropertyValue('--guide-wave').trim()
  const microphoneColor = css.getPropertyValue('--mic-wave').trim()
  const gridColor = css.getPropertyValue('--wave-grid').trim()
  const markerColor = css.getPropertyValue('--text').trim()
  const visibleSeconds = 7.5
  let width = 1
  let height = 1
  let pendingFrame: KaraokeFrame | undefined

  function draw(frame?: KaraokeFrame) {
    if (!context) return
    pendingFrame = frame
    context.clearRect(0, 0, width, height)
    const middle = height / 2
    const playhead = width * 0.5
    const barSpacing = width < 500 ? 4 : 6
    const time = frame?.currentTime ?? 0
    const left = time - visibleSeconds / 2

    context.beginPath()
    context.lineWidth = 1
    context.strokeStyle = gridColor
    for (let x = 0; x < width; x += 24) {
      context.moveTo(x + 0.5, 0)
      context.lineTo(x + 0.5, height)
    }
    for (let y = middle % 23; y < height; y += 23) {
      context.moveTo(0, y + 0.5)
      context.lineTo(width, y + 0.5)
    }
    context.stroke()

    function paint(values: ArrayLike<number>, color: string, microphone = false) {
      if (!context) return
      context.strokeStyle = color
      context.lineWidth = microphone ? 2.2 : 3
      context.lineCap = 'round'
      context.beginPath()
      for (let x = barSpacing / 2; x < width; x += barSpacing) {
        if (microphone && x > playhead) break
        const seconds = left + x / width * visibleSeconds
        const index = Math.round(seconds / song.guide.step)
        const value = values[index] ?? 0
        if (value < 0.011) continue
        const size = Math.min(1, value) * height * 0.4
        context.moveTo(x, middle - size)
        context.lineTo(x, middle + size)
      }
      context.stroke()
    }

    paint(song.guide.peaks, guideColor)
    if (frame) paint(frame.microphone, microphoneColor, true)
    context.strokeStyle = markerColor
    context.lineWidth = 1.5
    context.beginPath()
    context.moveTo(playhead, 8)
    context.lineTo(playhead, height - 8)
    context.stroke()
  }

  function resize() {
    if (!context) return
    width = canvas.clientWidth || 1
    height = canvas.clientHeight || 1
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    context.setTransform(scale, 0, 0, scale, 0, 0)
    draw(pendingFrame)
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  return { draw, disconnect: () => observer.disconnect() }
}

function usePlayerReadout({ song, status, theme, getFrame }: PlayerProps, canvas: RefObject<HTMLCanvasElement | null>, meter: RefObject<HTMLDivElement | null>) {
  const [readout, setReadout] = useState(initialReadout)
  const previous = useRef(initialReadout)

  useEffect(() => {
    if (!canvas.current) return
    const waveform = createWaveRenderer(canvas.current, song)
    let animation = 0

    function update() {
      const frame = getFrame()
      const time = frame?.currentTime ?? 0
      waveform?.draw(frame)
      if (meter.current) meter.current.style.transform = `scaleX(${Math.min(1, time / (frame?.duration || song.duration))})`
      const { line, word } = readLyrics(song.lyrics, time)
      const next = { second: Math.floor(time), line, word, score: frame?.score ?? null, mic: frame?.micActive ?? false }
      if (next.second !== previous.current.second || next.line !== previous.current.line || next.word !== previous.current.word || next.score !== previous.current.score || next.mic !== previous.current.mic) {
        previous.current = next
        setReadout(next)
      }
      if (status === 'playing') animation = requestAnimationFrame(update)
    }

    update()
    return () => {
      cancelAnimationFrame(animation)
      waveform?.disconnect()
    }
  }, [canvas, getFrame, meter, song, status, theme])

  return readout
}

export function Player(props: PlayerProps) {
  const { song, status, error, microphoneError, expectsMicrophone, volume, onPause, onResume, onVolume, onRetry } = props
  const canvas = useRef<HTMLCanvasElement>(null)
  const meter = useRef<HTMLDivElement>(null)
  const readout = usePlayerReadout(props, canvas, meter)
  const line = song.lyrics[readout.line]
  const next = song.lyrics[readout.line < 0 ? -readout.line - 1 : readout.line + 1]

  return (
    <main className="stage" id="principal">
      <section className="now-playing" aria-label="Faixa atual">
        <img src={song.cover} alt="" className="now-playing__cover" />
        <div className="now-playing__details">
          <div className="now-playing__line">
            <div><h1>{song.title}</h1><p>{song.artist}</p></div>
            <span className="playback-time"><time>{formatTime(readout.second)}</time> / {formatTime(song.duration)}</span>
          </div>
          <div className="playback-meter" aria-hidden="true"><div ref={meter} /></div>
        </div>
      </section>

      <section className="lyrics" aria-label="Letra da música">
        <p className={`lyrics__current${line ? '' : ' lyrics__current--waiting'}`}>
          {line?.words.length ? line.words.map((word, index) => (
            <span key={`${word.start}-${index}`} className={index <= readout.word ? 'lyric-sung' : ''}>{word.text}{index < line.words.length - 1 ? ' ' : ''}</span>
          )) : line?.text ?? (status === 'loading' ? 'Preparando a faixa…' : next ? 'Prepare a voz' : 'Instrumental')}
        </p>
        {next && <p className="lyrics__next">{next.text}</p>}
      </section>

      <section className="wave-panel" aria-label="Comparação das formas de onda">
        <div className="wave-toolbar">
          <div className="wave-legend"><span><i />Vocal da música</span><span><i />Seu microfone</span></div>
          <div className="wave-score"><strong>{readout.score ?? '—'} <small>/ 100</small></strong><Stars score={readout.score} /></div>
        </div>
        <canvas ref={canvas} className="wave-canvas" aria-label="Forma de onda do vocal original em laranja e do microfone em verde" role="img" />
      </section>

      {error && <p className="stage-error" role="alert">{error}</p>}

      <div className="stage-controls">
        <label className="volume"><Volume2 size={23} aria-hidden="true" /><span className="sr-only">Volume da música</span><input type="range" min="0" max="1" step="0.01" value={volume} onChange={(event) => onVolume(Number(event.target.value))} /></label>
        {status === 'playing' && <button className="action action--round" onClick={onPause}><Pause size={20} fill="currentColor" aria-hidden="true" />Pausar</button>}
        {status === 'paused' && <button className="action action--round" onClick={onResume}><Play size={20} fill="currentColor" aria-hidden="true" />Continuar</button>}
        {status === 'loading' && (
          <div className="stage-retry">
            <div className="stage-loading" role="status"><span />{expectsMicrophone ? 'Preparando áudio e microfone' : 'Carregando áudio'}</div>
            {expectsMicrophone && <button className="text-button" onClick={() => onRetry(false)}>Praticar sem microfone</button>}
          </div>
        )}
        {status === 'error' && (
          <div className="stage-retry">
            <button className="action action--round" onClick={() => onRetry(true)}><Mic size={20} aria-hidden="true" />Tentar novamente</button>
            {microphoneError && <button className="text-button" onClick={() => onRetry(false)}>Praticar sem microfone</button>}
          </div>
        )}
        <span className={`mic-status${readout.mic ? ' mic-status--on' : ''}`}>
          {readout.mic ? <Mic size={20} aria-hidden="true" /> : <MicOff size={20} aria-hidden="true" />}
          {readout.mic ? 'Microfone ativo' : 'Microfone desligado'}
        </span>
      </div>
    </main>
  )
}
