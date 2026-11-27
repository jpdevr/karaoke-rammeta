import { ArrowLeft, Mic, Pause, Play } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Song } from './catalog'
import { formatTime } from './Player'

type SongDetailProps = {
  song: Song
  previewing: boolean
  onPreview: () => void
  onStart: () => void
}

export function SongDetail({ song, previewing, onPreview, onStart }: SongDetailProps) {
  const previewLabel = previewing ? 'Parar prévia da música' : 'Ouvir prévia da música'
  return (
    <section className="song-detail" aria-labelledby="song-detail-heading">
      <div className="song-detail__album">
        <img src={song.cover} alt={`Capa de ${song.album || song.title}`} />
        <button className="preview-button" title={previewLabel} aria-label={previewLabel} onClick={onPreview}>
          {previewing ? <Pause fill="currentColor" size={24} aria-hidden="true" /> : <Play fill="currentColor" size={24} aria-hidden="true" />}
        </button>
      </div>
      <div className="song-detail__info">
        <h2 id="song-detail-heading">{song.title}</h2>
        <p>{song.artist}{song.year > 0 && <> <span>·</span> {song.year}</>} <span>·</span> {formatTime(song.duration)}</p>
      </div>
      <button className="action action--wide" onClick={onStart}><Mic aria-hidden="true" size={24} strokeWidth={2.5} />Cantar agora</button>
    </section>
  )
}

export function MobileSongSheet({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog className="song-sheet" ref={dialogRef} aria-labelledby="song-detail-heading"
      onCancel={(event) => {
        event.preventDefault()
        onDismiss()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss()
      }}>
      <div className="song-sheet__panel">
        <button className="song-sheet__back" onClick={onDismiss}>
          <ArrowLeft aria-hidden="true" size={18} />Voltar às músicas
        </button>
        {children}
      </div>
    </dialog>
  )
}
