/**
 * Deezer 공개 API (키·로그인 없음): 아티스트 라디오 — 그 아티스트를 듣는 사람들이 함께 듣는 곡 25곡 (Deezer의 추천).
 * 추천(discover/radio.ts)의 '처음 듣는 곡' 재료. 보내는 건 아티스트 이름·id뿐이다 (누가 듣는지는 보내지 않는다).
 *
 * - 아티스트 찾기: 이름 검색 맨 위가 라디오 없는 중복 프로필(팬 10명 남짓)인 일이 흔하다 ('기리보이', 'DAY6', 2026-12 확인).
 *   두 표기(한글 · 카탈로그 영문)로 찾아 이름이 같은 것 중 팬이 가장 많은 쪽. 그게 작으면(팬 1000 미만) 맨 위 결과가
 *   훨씬 크면 그쪽 ('우원재' → 'Woo'). 22명 중 21명이 라디오까지 나왔다 (맨 위만 쓰면 15명)
 * - 라디오는 부를 때마다 섞여 나온다 (같은 아티스트 두 번에 25곡 중 4곡만 겹침): 순서에 뜻이 없다
 * - Deezer는 오류도 200으로 준다 ({ error: { code } }). 800(데이터 없음)은 빈 목록
 * - 한도: 몇 초에 수십 번을 넘으면 4(Quota limit exceeded)를 준다 (2026-12, 35번쯤에서 걸림). 넓은 풀은 추천 한 번에 스무 번 가까이
 *   부르므로 5초에 40번으로 줄 세우고, 오래 기다려야 하면 기다리지 않고 그 재료만 뺀다. 한도에 걸리면 10초 쉰다
 * 실패하면 빈 목록·null: 추천은 이 재료만 빼고 계산한다
 */
import { getJson, RateLimiter, TtlCache } from './http.ts'

const BASE = 'https://api.deezer.com'
const TIMEOUT_MS = 2_500
/** 이름이 같은 프로필이 이보다 작으면 맨 위 결과도 본다 */
const SMALL_FANS = 1_000
const limiter = new RateLimiter(40, 5_000)
/** 한도에 걸린 뒤 이 시각까지는 묻지 않는다 */
let coolUntil = 0

export interface RadioTrack {
  deezerId: number
  title: string
  artist: string
  durationSec: number | null
  /** Deezer 인기 (클수록 많이 듣는다) */
  rank: number
}

export interface RelatedArtist {
  id: number
  name: string
  fans: number
}

interface DeezerError {
  error?: { code?: number; message?: string }
}
interface ArtistHit {
  id: number
  name: string
  nb_fan?: number
}
interface TrackHit {
  id: number
  title?: string
  title_short?: string
  duration?: number
  rank?: number
  artist?: { id: number; name: string }
}

/** 이름 → 아티스트 id (못 찾음 null도 기억) */
const artistCache = new TtlCache<number | null>(7 * 24 * 60 * 60_000, 3000)
/** 아티스트 → 라디오. 섞여 나오니 오래 두지 않는다 (다시 부르면 다른 곡들) */
const radioCache = new TtlCache<RadioTrack[]>(20 * 60_000, 1000)
/** 아티스트 → 비슷한 아티스트 (잘 안 바뀐다) */
const relatedCache = new TtlCache<RelatedArtist[]>(7 * 24 * 60 * 60_000, 3000)
const inflight = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const cur = inflight.get(key)
  if (cur) return cur as Promise<T>
  const p = fn().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** data가 없다(800)면 null, 다른 오류는 던진다 */
async function get<T>(path: string, params: Record<string, string> = {}): Promise<T[] | null> {
  if (Date.now() < coolUntil) throw new Error('deezer cooling down')
  const url = new URL(path, BASE)
  url.search = new URLSearchParams(params).toString()
  await limiter.take({ maxWaitMs: 1_500 })
  const body = await getJson<{ data?: T[] } & DeezerError>(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (body.error) {
    if (body.error.code === 800) return null
    if (body.error.code === 4) coolUntil = Date.now() + 10_000
    throw new Error(`deezer ${body.error.code ?? '?'} ${body.error.message ?? ''}`.trim())
  }
  return body.data ?? []
}

/** 대소문자·띄어쓰기·기호 무시 */
const nameKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')

/** 아티스트 이름(표기 여럿) → Deezer 아티스트 id. 못 찾으면 null */
export function deezerArtistId(names: (string | null | undefined)[]): Promise<number | null> {
  const ns = [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n))]
  const key = ns.map(nameKey).sort().join('|')
  if (!key) return Promise.resolve(null)
  const hit = artistCache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  return once(`artist:${key}`, async () => {
    const results = await Promise.all(ns.map((n) => get<ArtistHit>('/search/artist', { q: n, limit: '10' }).then((r) => r ?? [])))
    const fans = (a: ArtistHit | undefined) => a?.nb_fan ?? 0
    const wanted = new Set(ns.map(nameKey))
    const exact = results
      .flat()
      .filter((a) => wanted.has(nameKey(a.name)))
      .sort((a, b) => fans(b) - fans(a))[0]
    const top = results
      .map((r) => r[0])
      .filter((a): a is ArtistHit => !!a)
      .sort((a, b) => fans(b) - fans(a))[0]
    const pick = exact && (fans(exact) >= SMALL_FANS || !top || fans(top) <= fans(exact) * 10) ? exact : (top ?? null)
    const id = pick?.id ?? null
    artistCache.set(key, id, id === null ? 24 * 60 * 60_000 : undefined)
    return id
  })
}

/** 아티스트 라디오 (25곡, 부를 때마다 다르다). 데이터가 없으면 빈 목록 (잠깐만 기억: 나중엔 나오기도 한다) */
export function artistRadio(artistId: number): Promise<RadioTrack[]> {
  const key = String(artistId)
  const hit = radioCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`radio:${key}`, async () => {
    const data = await get<TrackHit>(`/artist/${artistId}/radio`)
    const tracks = (data ?? []).flatMap((t) =>
      t.id && t.artist?.name && (t.title_short || t.title)
        ? [{ deezerId: t.id, title: (t.title_short || t.title)!, artist: t.artist.name, durationSec: t.duration ?? null, rank: t.rank ?? 0 }]
        : [],
    )
    radioCache.set(key, tracks, tracks.length ? undefined : 5 * 60_000)
    return tracks
  })
}

/** 비슷한 아티스트 (Deezer 순서대로). 없으면 빈 목록 */
export function deezerRelated(artistId: number, limit = 10): Promise<RelatedArtist[]> {
  const key = `${artistId}:${limit}`
  const hit = relatedCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`related:${key}`, async () => {
    const data = await get<ArtistHit>(`/artist/${artistId}/related`, { limit: String(limit) })
    const list = (data ?? []).map((a) => ({ id: a.id, name: a.name, fans: a.nb_fan ?? 0 }))
    relatedCache.set(key, list, list.length ? undefined : 60 * 60_000)
    return list
  })
}
