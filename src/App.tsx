import { ArrowLeft, Mic, Moon, RotateCcw, Sun } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createKaraoke, createPreview, KaraokeMicrophoneError, warmAudio, type KaraokeScore } from './audio/engine'
import { loadSong, songs, type PlayableSong, type Song } from './catalog'
import { getSongProgress, loadHistory, recordScore, recordView, saveHistory, setHistoryTheme } from './history'
import { Player, type PlaybackStatus } from './Player'
import { InformationPage, PrototypeNotice, StorageNotice } from './SiteInformation'
import { MobileSongSheet, SongDetail } from './SongDetail'
import { Stars } from './Stars'

type Screen = 'library' | 'player' | 'result'

const emptyGuide = { step: 0.02, peaks: [], pitches: [] }
const mobileQuery = '(max-width: 680px)'
const prototypeNoticeKey = 'karaoke-rammeta:prototype-notice:v1'
const storageNoticeKey = 'karaoke-rammeta:storage-notice:v1'
const path = window.location.pathname.replace(/\/+$/, '')
const informationPage = path === '/privacidade' ? 'privacy' : path === '/sobre' ? 'about' : null

function hasAcknowledged(key: string) {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function rememberAcknowledgment(key: string) {
  try {
    localStorage.setItem(key, '1')
  } catch {
    // The current visit can continue if storage is blocked.
  }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Ocorreu um erro. Tente novamente.'
}

export function App() {
  const [history, setHistory] = useState(loadHistory)
  const [prototypeAcknowledged, setPrototypeAcknowledged] = useState(() => hasAcknowledged(prototypeNoticeKey))
  const [storageAcknowledged, setStorageAcknowledged] = useState(() => hasAcknowledged(storageNoticeKey))
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(mobileQuery).matches)
  const [songSheetOpen, setSongSheetOpen] = useState(false)
  const [screen, setScreen] = useState<Screen>('library')
  const [selectedSongId, setSelectedSongId] = useState(songs[0]?.id)
  const [armedSongId, setArmedSongId] = useState<string | null>(null)
  const [playingSong, setPlayingSong] = useState<PlayableSong | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [status, setStatus] = useState<PlaybackStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [microphoneError, setMicrophoneError] = useState(false)
  const [expectsMicrophone, setExpectsMicrophone] = useState(true)
  const [result, setResult] = useState<KaraokeScore | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [volume, setVolume] = useState(0.85)
  const activePreview = useRef<ReturnType<typeof createPreview> | null>(null)
  const activeRun = useRef<ReturnType<typeof createKaraoke> | null>(null)
  const songButton = useRef<HTMLButtonElement>(null)
  const resultTitle = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef(false)
  const selectedSong = songs.find((song) => song.id === selectedSongId)
  const resultProgress = playingSong && screen === 'result' ? getSongProgress(history, playingSong.id) : null
  const theme = history.theme

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#0c0810')
  }, [theme])

  useEffect(() => {
    if (!saveHistory(history)) setNotice('Não foi possível salvar o progresso neste navegador.')
  }, [history])

  useEffect(() => {
    const viewport = window.matchMedia(mobileQuery)
    function updateViewport() {
      setIsMobile(viewport.matches)
      if (!viewport.matches) setSongSheetOpen(false)
    }
    viewport.addEventListener('change', updateViewport)
    updateViewport()
    return () => viewport.removeEventListener('change', updateViewport)
  }, [])

  useEffect(() => {
    if (informationPage) {
      document.title = `${informationPage === 'privacy' ? 'Aviso de privacidade' : 'Sobre o projeto'} · Rammeta Karaokê`
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const dismiss = window.setTimeout(() => setNotice(null), 8500)
    return () => window.clearTimeout(dismiss)
  }, [notice])

  useEffect(() => {
    if (screen === 'player' || screen === 'result') window.scrollTo(0, 0)
    if (screen === 'result') resultTitle.current?.focus({ preventScroll: true })
    if (screen === 'library' && returnFocus.current) {
      returnFocus.current = false
      songButton.current?.focus()
    }
  }, [screen])

  useEffect(() => {
    function pauseWhenHidden() {
      const run = activeRun.current
      if (document.hidden && run?.getFrame().playing) {
        run.pause()
        setStatus('paused')
      }
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden)
      activePreview.current?.stop()
      activeRun.current?.stop()
    }
  }, [])

  function stopPreview() {
    activePreview.current?.stop()
    activePreview.current = null
    setPreviewing(false)
  }

  function selectSong(song: Song) {
    if (armedSongId !== song.id) setHistory((previous) => recordView(previous, song.id))
    setSelectedSongId(song.id)
    setArmedSongId(song.id)
  }

  function previewSong(song: Song) {
    stopPreview()
    selectSong(song)
    const preview = createPreview(song.previewSources, song.preview.start, song.preview.duration, () => {
      if (activePreview.current === preview) {
        activePreview.current = null
        setPreviewing(false)
      }
    })
    activePreview.current = preview
    setPreviewing(true)
    void preview.play().catch((reason: unknown) => {
      if (activePreview.current !== preview) return
      stopPreview()
      setNotice(message(reason))
    })
    void warmAudio(song.audioSources)
    void loadSong(song).catch(() => undefined)
  }

  function showError(reason: unknown) {
    setStatus('error')
    setMicrophoneError(reason instanceof KaraokeMicrophoneError)
    setError(message(reason))
  }

  async function startSong(song: Song, withMicrophone = true) {
    stopPreview()
    setSongSheetOpen(false)
    activeRun.current?.stop()
    selectSong(song)
    setPlayingSong({ ...song, lyrics: [], guide: emptyGuide })
    setResult(null)
    setError(null)
    setMicrophoneError(false)
    setExpectsMicrophone(withMicrophone)
    setScreen('player')
    setStatus('loading')
    const prepared = loadSong(song)
    const run = createKaraoke({ audioSources: song.audioSources, guide: () => prepared.then(({ guide }) => guide) }, {
      onEnd(finalScore) {
        if (activeRun.current !== run) return
        if (finalScore.score !== null) {
          const score = finalScore.score
          setHistory((previous) => recordScore(previous, song.id, score))
        }
        setResult(finalScore)
        setScreen('result')
      },
      onError(reason) {
        if (activeRun.current === run) showError(reason)
      },
    })
    activeRun.current = run
    void prepared.then((readySong) => {
      if (activeRun.current === run) setPlayingSong(readySong)
    }, () => undefined)
    run.setVolume(volume)
    try {
      await run.start(withMicrophone)
      if (activeRun.current !== run) return
      if (document.hidden) {
        run.pause()
        setStatus('paused')
      } else {
        setStatus('playing')
      }
    } catch (reason) {
      if (activeRun.current === run) showError(reason)
    }
  }

  function chooseSong(song: Song) {
    if (isMobile) {
      previewSong(song)
      setSongSheetOpen(true)
    } else if (armedSongId === song.id) void startSong(song)
    else previewSong(song)
  }

  function dismissSongSheet() {
    stopPreview()
    setArmedSongId(null)
    setSongSheetOpen(false)
  }

  function goToLibrary() {
    activeRun.current?.stop()
    activeRun.current = null
    stopPreview()
    setPlayingSong(null)
    setArmedSongId(null)
    returnFocus.current = true
    setScreen('library')
  }

  function pauseSong() {
    activeRun.current?.pause()
    setStatus('paused')
  }

  async function resumeSong() {
    const run = activeRun.current
    try {
      await run?.resume()
      if (run === activeRun.current) setStatus('playing')
    } catch (reason) {
      if (run === activeRun.current) showError(reason)
    }
  }

  function changeVolume(value: number) {
    setVolume(value)
    activeRun.current?.setVolume(value)
  }

  const getFrame = useCallback(() => activeRun.current?.getFrame(), [])
  const showLibrary = !informationPage && screen === 'library'
  const songDetail = selectedSong && (isMobile ? songSheetOpen : true) ? (
    <SongDetail song={selectedSong} previewing={previewing}
      onPreview={previewing ? stopPreview : () => previewSong(selectedSong)}
      onStart={() => void startSong(selectedSong)} />
  ) : null

  return (
    <div className={`app-shell app-shell--${screen}`}>
      <a className="skip-link" href="#principal">Pular para o conteúdo</a>
      <header className="site-header layout">
        {screen !== 'library' && <button className="back-button" onClick={goToLibrary}><ArrowLeft size={20} aria-hidden="true" /><span>Voltar às músicas</span></button>}
        <div className="brand" aria-label="Rammeta Karaokê">
          <span className="brand__icon"><Mic size={28} strokeWidth={2.6} aria-hidden="true" /></span>
          <div className="brand__type"><span>rammeta<span className="brand__dot">.</span></span><small>Karaokê</small></div>
        </div>
        <button className="theme-button" aria-label={theme === 'dark' ? 'Ativar modo claro' : 'Ativar modo escuro'} onClick={() => setHistory((previous) => setHistoryTheme(previous, previous.theme === 'dark' ? 'light' : 'dark'))}>
          {theme === 'dark' ? <Sun size={21} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
        </button>
      </header>

      {informationPage && <InformationPage page={informationPage} />}

      {showLibrary && (
        <main className="library layout" id="principal">
          <section className="song-list" aria-labelledby="song-list-heading">
            <h1 className="library-title">Escolha sua <em>música.</em></h1>
            <div className="list-heading"><h2 id="song-list-heading">Músicas</h2><span>{songs.length} {songs.length === 1 ? 'faixa' : 'faixas'}</span></div>
            {songs.length > 0 ? (
              <ul className="song-rows">
                {songs.map((song) => {
                  const { bestScore } = getSongProgress(history, song.id)
                  return (
                    <li key={song.id}>
                      <button className="song-row" ref={song.id === selectedSongId ? songButton : null} onClick={() => chooseSong(song)}
                        aria-haspopup={isMobile ? 'dialog' : undefined} aria-pressed={isMobile ? undefined : song.id === armedSongId}>
                        <img src={song.cover} loading="lazy" alt="" />
                        <span className="song-row__name"><strong>{song.title}</strong><span>{song.artist}</span></span>
                        <span className="song-row__score">
                          <Stars score={bestScore} />
                          <span>{bestScore === null ? 'Sem pontuação' : `Recorde ${bestScore}/100`}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : <p className="empty-catalog">Nenhuma faixa disponível.</p>}
          </section>

          {isMobile && songDetail ? <MobileSongSheet onDismiss={dismissSongSheet}>{songDetail}</MobileSongSheet> : songDetail}
        </main>
      )}

      {screen === 'player' && playingSong && (
        <Player song={playingSong} status={status} error={error} microphoneError={microphoneError} expectsMicrophone={expectsMicrophone} theme={theme} volume={volume} getFrame={getFrame}
          onPause={pauseSong} onResume={() => void resumeSong()} onVolume={changeVolume} onRetry={(microphone) => void startSong(playingSong, microphone)} />
      )}

      {screen === 'result' && result && playingSong && (
        <main className="result layout" id="principal">
          <section className="result-card">
            <img className="result-cover" src={playingSong.cover} alt="" />
            <h1 tabIndex={-1} ref={resultTitle}>{result.score === null ? 'Prática concluída' : 'Pontuação final'}</h1>
            <p className="result-song">{playingSong.title} <span>·</span> {playingSong.artist}</p>
            {result.score !== null && (
              <>
                <div className={`result-score${result.score === 100 ? ' result-score--perfect' : ''}`}>{result.score}<small>/100</small></div>
                <Stars score={result.score} large />
                <p className="result-detail">Voz detectada em {result.coverage}% dos trechos <span>·</span> Recorde {resultProgress?.bestScore ?? result.score}/100</p>
              </>
            )}
            <div className="result-actions">
              <button className="action action--round" onClick={() => void startSong(playingSong, result.score !== null)}><RotateCcw size={19} aria-hidden="true" />Cantar de novo</button>
              <button className="text-button" onClick={goToLibrary}>Voltar às músicas</button>
            </div>
          </section>
        </main>
      )}

      {(showLibrary || informationPage) && (
        <footer className="site-footer layout">
          <nav aria-label="Informações do site">
            <a href="/privacidade" aria-current={informationPage === 'privacy' ? 'page' : undefined}>Privacidade</a>
            <a href="/sobre" aria-current={informationPage === 'about' ? 'page' : undefined}>Sobre o projeto</a>
          </nav>
        </footer>
      )}

      {showLibrary && !prototypeAcknowledged && <PrototypeNotice onAcknowledge={() => {
        rememberAcknowledgment(prototypeNoticeKey)
        setPrototypeAcknowledged(true)
      }} />}
      {showLibrary && prototypeAcknowledged && !storageAcknowledged && <StorageNotice onAcknowledge={() => {
        rememberAcknowledgment(storageNoticeKey)
        setStorageAcknowledged(true)
      }} />}

      {notice && <div className="notice" role="alert">{notice}</div>}
    </div>
  )
}
