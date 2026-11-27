const mediaCacheName = 'rammeta-audio-v1'
const maxCachedTracks = 6
const maxCachedTrackSize = 8 * 1024 * 1024
const transfers = new Map<string, Promise<ArrayBuffer>>()
let pendingWarm = Promise.resolve()
let latestWarm = 0

function sourceType(source: string) {
  const path = new URL(source, document.baseURI).pathname
  if (path.endsWith('.m4a')) return 'audio/mp4; codecs="mp4a.40.2"'
  if (path.endsWith('.opus')) return 'audio/ogg; codecs="opus"'
  if (path.endsWith('.ogg')) return 'audio/ogg'
  if (path.endsWith('.mp3')) return 'audio/mpeg'
  return ''
}

export function orderedAudioSources(sources: readonly string[]) {
  const audio = new Audio()
  const supported: string[] = []
  const fallbacks: string[] = []

  for (const source of sources) {
    const type = sourceType(source)
    const group = !type || audio.canPlayType(type) ? supported : fallbacks
    group.push(source)
  }

  return [...supported, ...fallbacks]
}

async function getMediaCache(url: URL) {
  if (!import.meta.env.PROD || url.origin !== location.origin || !('caches' in globalThis)) {
    return undefined
  }

  return caches.open(mediaCacheName).catch(() => undefined)
}

async function cacheAudio(cache: Cache, url: string, data: ArrayBuffer) {
  await cache.put(url, new Response(data))
  const keys = await cache.keys()
  // Cache Storage returns keys in insertion order. Evict the oldest downloads.
  const overflow = Math.max(0, keys.length - maxCachedTracks)
  await Promise.all(keys.slice(0, overflow).map((key) => cache.delete(key)))
}

async function fetchAudio(url: URL) {
  const cache = await getMediaCache(url)
  const cached = await cache?.match(url.href).then((entry) => entry?.arrayBuffer()).catch(() => undefined)
  if (cached) return cached

  const response = await fetch(url)
  if (!response.ok) throw new Error('Não foi possível baixar o áudio.')

  const data = await response.arrayBuffer()
  if (cache && data.byteLength <= maxCachedTrackSize) {
    await cacheAudio(cache, url.href, data).catch(() => undefined)
  }
  return data
}

function transfer(source: string) {
  const url = new URL(source, document.baseURI)
  const pending = transfers.get(url.href)
  if (pending) return pending

  const request = fetchAudio(url).finally(() => transfers.delete(url.href))
  transfers.set(url.href, request)
  return request
}

export function warmAudio(sources: readonly string[]) {
  const request = ++latestWarm
  pendingWarm = pendingWarm.then(async () => {
    if (request !== latestWarm) return

    for (const source of orderedAudioSources(sources)) {
      if (request !== latestWarm) return
      try {
        await transfer(source)
        return
      } catch {
        // A reprodução tentará o próximo formato se houver uma falha no download.
      }
    }
  }).catch(() => undefined)
  return pendingWarm
}

export async function decodeAudio(context: AudioContext, sources: readonly string[]) {
  for (const source of orderedAudioSources(sources)) {
    try {
      const data = await transfer(source)
      if (context.state === 'closed') break
      return await context.decodeAudioData(data.slice(0))
    } catch {
      // O próximo formato ainda pode ser compatível com o navegador.
    }
  }

  throw new Error('Não foi possível carregar o áudio da música.')
}
