import type { ReferenceGuide } from './audio/engine'

export interface LyricWord {
  start: number
  end: number
  text: string
}

export interface LyricLine extends LyricWord {
  words: readonly LyricWord[]
}

interface SongMetadata {
  id: string
  title: string
  artist: string
  album: string
  year: number
  genre: string
  duration: number
  preview: { start: number; duration: number }
}

export interface Song extends SongMetadata {
  cover: string
  audioSources: readonly string[]
  previewSources: readonly string[]
}

export interface PlayableSong extends Song {
  lyrics: readonly LyricLine[]
  guide: ReferenceGuide
}

const metadata = import.meta.glob<SongMetadata>('./songs/*/meta.json', { eager: true, import: 'default' })
const assets = import.meta.glob<string>('./songs/*/{album.jpg,backing.ogg,backing.m4a,preview.ogg,preview.m4a}', {
  eager: true, import: 'default', query: '?url',
})
const details = import.meta.glob<{ lyrics: readonly LyricLine[] }>('./songs/*/song.json', { import: 'default' })
const guides = import.meta.glob<ReferenceGuide>('./songs/*/guide.json', { import: 'default' })
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

export const songs = Object.values(metadata).flatMap((song): Song[] => {
  const folder = `./songs/${song.id}`
  const cover = assets[`${folder}/album.jpg`]
  const audioSources = [assets[`${folder}/backing.ogg`], assets[`${folder}/backing.m4a`]].filter(Boolean)
  const previewSources = [assets[`${folder}/preview.ogg`], assets[`${folder}/preview.m4a`]].filter(Boolean)
  if (!cover || !audioSources.length || !previewSources.length || !details[`${folder}/song.json`] || !guides[`${folder}/guide.json`]) return []
  return [{
    ...song,
    cover,
    audioSources,
    previewSources,
  }]
}).sort((left, right) => collator.compare(left.artist, right.artist) || collator.compare(left.title, right.title))

export async function loadSong(song: Song): Promise<PlayableSong> {
  const root = `./songs/${song.id}`
  try {
    const [{ lyrics }, guide] = await Promise.all([details[`${root}/song.json`](), guides[`${root}/guide.json`]()])
    return { ...song, lyrics, guide }
  } catch {
    throw new Error('Não foi possível carregar a letra e a referência vocal desta faixa.')
  }
}
