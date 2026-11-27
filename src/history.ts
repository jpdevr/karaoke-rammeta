export type Theme = 'dark' | 'light'

type ViewedSong = {
  songId: string
  viewedAt: string
}

type SongAttempt = {
  id: string
  songId: string
  score: number
  completedAt: string
}

export type KaraokeHistory = {
  app: 'karaoke-rammeta'
  version: 1
  theme: Theme
  viewed: ViewedSong[]
  attempts: SongAttempt[]
}

export type SongProgress = {
  lastViewedAt: string | null
  lastScore: number | null
  bestScore: number | null
  playCount: number
}

const storageKey = 'karaoke-rammeta:history'

function emptyHistory(): KaraokeHistory {
  return { app: 'karaoke-rammeta', version: 1, theme: 'dark', viewed: [], attempts: [] }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString() === value
}

function isViewedSong(value: unknown): value is ViewedSong {
  return isObject(value) && isId(value.songId) && isDate(value.viewedAt)
}

function isAttempt(value: unknown): value is SongAttempt {
  return isObject(value) && isId(value.id) && isId(value.songId)
    && typeof value.score === 'number' && Number.isInteger(value.score)
    && value.score >= 0 && value.score <= 100 && isDate(value.completedAt)
}

function parseHistory(json: string): KaraokeHistory {
  const value: unknown = JSON.parse(json)

  if (!isObject(value) || value.app !== 'karaoke-rammeta' || value.version !== 1) {
    throw new Error('Histórico incompatível.')
  }

  const { theme, viewed, attempts } = value
  if ((theme !== 'light' && theme !== 'dark') || !Array.isArray(viewed) || !viewed.every(isViewedSong)
    || !Array.isArray(attempts) || !attempts.every(isAttempt)) {
    throw new Error('Dados de histórico inválidos.')
  }

  return {
    app: 'karaoke-rammeta',
    version: 1,
    theme,
    viewed: viewed.map(({ songId, viewedAt }) => ({ songId, viewedAt })),
    attempts: attempts.map(({ id, songId, score, completedAt }) => ({ id, songId, score, completedAt })),
  }
}

function mergeHistory(current: KaraokeHistory, incoming: KaraokeHistory): KaraokeHistory {
  const viewed = new Map<string, ViewedSong>()
  for (const entry of [...current.viewed, ...incoming.viewed]) {
    const previous = viewed.get(entry.songId)
    if (!previous || entry.viewedAt > previous.viewedAt) viewed.set(entry.songId, entry)
  }

  const attempts = new Map<string, SongAttempt>()
  for (const attempt of [...current.attempts, ...incoming.attempts]) {
    if (!attempts.has(attempt.id)) attempts.set(attempt.id, attempt)
  }

  return { ...current, viewed: [...viewed.values()], attempts: [...attempts.values()] }
}

export function loadHistory(): KaraokeHistory {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) {
      const history = parseHistory(saved)
      return mergeHistory({ ...emptyHistory(), theme: history.theme }, history)
    }
  } catch {
    // Storage may be unavailable or have been cleared or edited outside the app.
  }
  return emptyHistory()
}

export function saveHistory(history: KaraokeHistory): boolean {
  try {
    const latest = mergeHistory(history, loadHistory())
    localStorage.setItem(storageKey, JSON.stringify(latest))
    return true
  } catch {
    return false
  }
}

export function setHistoryTheme(history: KaraokeHistory, theme: Theme): KaraokeHistory {
  return { ...history, theme }
}

export function recordView(history: KaraokeHistory, songId: string): KaraokeHistory {
  const viewedAt = new Date().toISOString()
  return {
    ...history,
    viewed: [...history.viewed.filter((entry) => entry.songId !== songId), { songId, viewedAt }],
  }
}

export function recordScore(history: KaraokeHistory, songId: string, score: number): KaraokeHistory {
  if (!Number.isFinite(score)) return history
  const attempt = {
    id: crypto.randomUUID(),
    songId,
    score: Math.max(0, Math.min(100, Math.round(score))),
    completedAt: new Date().toISOString(),
  }
  return { ...history, attempts: [...history.attempts, attempt] }
}

export function getSongProgress(history: KaraokeHistory, songId: string): SongProgress {
  const lastViewedAt = history.viewed.find((entry) => entry.songId === songId)?.viewedAt ?? null
  let lastAttempt: SongAttempt | undefined
  let bestScore: number | null = null
  let playCount = 0

  for (const attempt of history.attempts) {
    if (attempt.songId !== songId) continue
    playCount += 1
    bestScore = Math.max(bestScore ?? 0, attempt.score)
    if (!lastAttempt || attempt.completedAt >= lastAttempt.completedAt) lastAttempt = attempt
  }

  return { lastViewedAt, lastScore: lastAttempt?.score ?? null, bestScore, playCount }
}

