/**
 * iTunes Search API (키 없음). 공식 문서상 대략 분당 20회 제한이라 결과를 캐시하고 요청을 줄 세운다.
 * https://performance-partners.apple.com/search-api
 *
 * 한국 스토어프런트는 음원을 팔지 않아 search(entity=song) 결과가 0개다 (2026-12 확인).
 * 그래서 검색·카탈로그는 US(ITUNES_COUNTRY)에서 하고 — US 검색도 한글 검색어를 잘 찾는다 —
 * 같은 id를 KR(ITUNES_LOCALE_COUNTRY)에서 lookup하면 한글 표기('라일락', '아이유')가 나오므로 그걸 표시명으로 쓴다.
 * US 표기는 alt로 남겨서 YouTube 매칭·가사 검색에 같이 쓴다.
 */
import { asc, lt } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { itunesCache } from '../db/schema.ts'
import { env } from '../env.ts'
import { getJson, RateLimitedError, RateLimiter, TtlCache, type TakeOptions } from './http.ts'

export interface ItunesTrack {
  itunesId: number
  artistId: number | null
  /** 표시용 (현지화) */
  title: string
  artist: string
  album: string | null
  genre: string | null
  durationMs: number | null
  artworkUrl: string | null
  releaseDate: string | null
  /** 카탈로그 스토어 표기. 현지화 표기와 같으면 null */
  altTitle: string | null
  altArtist: string | null
}

interface RawResult {
  wrapperType?: string
  kind?: string
  collectionType?: string
  trackId?: number
  artistId?: number
  collectionId?: number
  trackName?: string
  artistName?: string
  collectionName?: string
  trackCount?: number
  discNumber?: number
  trackNumber?: number
  primaryGenreName?: string
  trackTimeMillis?: number
  artworkUrl100?: string
  releaseDate?: string
}

type Raw = Required<Pick<RawResult, 'trackId' | 'trackName' | 'artistName'>> & RawResult

let limiter = new RateLimiter(env.itunesPerMinute, 60_000)
const searchCache = new TtlCache<ItunesTrack[]>(60 * 60_000)
const trackCache = new TtlCache<ItunesTrack>(24 * 60 * 60_000, 20_000)
const DAY = 24 * 60 * 60_000
/** 추천 재료(아티스트 곡 · 이름 → 아티스트 · 곡 검색)는 DB에도 일주일 (못 찾음은 하루): 재시작해도 다시 묻지 않는다 */
const KEEP_MS = 7 * DAY
const KEEP_MISS_MS = DAY
const artistCache = new TtlCache<ItunesTrack[]>(KEEP_MS, 3000)
/** 같은 요청이 동시에 여러 번 오면(여러 친구가 같은 검색) 한 번만 나간다 */
const inflight = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = inflight.get(key)
  if (hit) return hit as Promise<T>
  const p = fn().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** 100x100 → 큰 아트워크. iTunes CDN은 경로의 크기 지정만 바꾸면 된다. */
export const artwork = (url: string | undefined, size = 600) =>
  url ? url.replace(/\/\d+x\d+(bb)?\.(jpg|png|webp)$/, `/${size}x${size}bb.jpg`) : null

const isSong = (r: RawResult): r is Raw =>
  r.wrapperType === 'track' && r.kind === 'song' && !!r.trackId && !!r.trackName && !!r.artistName

/**
 * 사람이 기다리는 요청(검색, 큐에 넣기)이 먼저, 추천용 조회는 뒤로. 오래 기다려야 하면 매달리지 않고 실패한다
 * (검색은 429 → 화면에서 잠시 후 재시도, 추천은 그 재료만 빼고 계산).
 */
export const URGENT: TakeOptions = { priority: 0, maxWaitMs: 5_000 }
const SOFT: TakeOptions = { priority: 0, maxWaitMs: 1_500, label: 'soft' }
/** 추천 재료: 창의 40%는 사람(검색·큐에 넣기) 몫으로 남기고, 모자라면 기다리지 않고 그 재료만 뺀다 (못 받은 건 미뤄 뒀다 WARM으로) */
export const BACKGROUND: TakeOptions = { priority: 10, maxWaitMs: 2_000, reserveShare: 0.4, label: 'background' }
/**
 * 추천의 덤 재료(시드 아티스트 본인 곡: DB에 그 아티스트 곡이 있으면 그걸로 대신한다): 창의 70%는 남겨 두고 그 아래로 비어 있을 때만.
 * 처음엔 Deezer 라디오 곡 잇기에 썼는데, 같은 추천의 아티스트 · 비슷한 아티스트 조회가 먼저 창을 채워 라디오 검색은 늘 실패했다
 * (배포 뒤 자동 재생 43번에 라디오 검색 실패 127번: 2026-12) → 라디오는 BACKGROUND, 대신할 게 있는 시드 아티스트 곡이 여기로
 */
export const SPARE: TakeOptions = { priority: 20, maxWaitMs: 0, reserveShare: 0.7, label: 'spare' }
/**
 * 미뤄 둔 추천 재료를 한가할 때 받는 줄: 창의 절반은 남겨 둔다 (사람 몫 + 바로 오는 자동 재생 몫).
 * 빨리 넘기면 자동 재생이 몇 초마다 불려 그때그때 받을 몫이 모자랐다 → 못 받은 건 줄 세워 두었다가 빈 시간에 받아 DB에 남긴다
 */
export const WARM: TakeOptions = { priority: 30, maxWaitMs: 0, reserveShare: 0.5, label: 'warm' }
/** 캐시에 있는 재료만 (요청하지 않고 바로 '몫 없음'): 자동 재생이 모아 둔 재료를 읽을 때. 없는 재료는 줄 세워 한가할 때 받는다 */
export const CACHE_ONLY: TakeOptions = { priority: 40, maxWaitMs: 0, reserveShare: 1, label: 'cache' }

/** 줄별 요청 수 (ok: 나감, limited: 몫이 없어 안 나감). 자동 재생 로그 · 테스트에서 본다 */
export const itunesStats = { ok: {} as Record<string, number>, limited: {} as Record<string, number> }
const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1)
export const itunesStatsLine = () =>
  ['background', 'spare', 'warm', 'cache'].map((k) => `${k}:${itunesStats.ok[k] ?? 0}/${itunesStats.limited[k] ?? 0}`).join(' ')

async function callAll(path: 'search' | 'lookup', params: Record<string, string>, want: TakeOptions): Promise<RawResult[]> {
  const url = new URL(`https://itunes.apple.com/${path}`)
  url.search = new URLSearchParams(params).toString()
  const label = want.label ?? 'urgent'
  try {
    await limiter.take(want)
  } catch (e) {
    if (e instanceof RateLimitedError) bump(itunesStats.limited, label)
    throw e
  }
  bump(itunesStats.ok, label)
  return (await getJson<{ results: RawResult[] }>(url)).results
}

async function call(path: 'search' | 'lookup', params: Record<string, string>, want: TakeOptions): Promise<Raw[]> {
  return (await callAll(path, params, want)).filter(isSong)
}

/**
 * 카탈로그 결과에 현지화 표기를 입힌다 (id 묶어서 lookup 1회). 붐비거나 실패하면 카탈로그 표기 그대로 주되
 * 그 결과는 오래 캐시하지 않는다 (localized=false).
 */
async function localize(raws: Raw[], want: TakeOptions = SOFT): Promise<{ tracks: ItunesTrack[]; localized: boolean }> {
  const local = new Map<number, Raw>()
  let localized = true
  if (raws.length && env.itunesLocaleCountry !== env.itunesCountry) {
    localized = false
    try {
      const ids = [...new Set(raws.map((r) => r.trackId))]
      // 표시명 현지화는 있으면 좋은 것: 붐비면 기다리지 않고 카탈로그 표기로
      for (const r of await call('lookup', { id: ids.join(','), country: env.itunesLocaleCountry }, want)) {
        local.set(r.trackId, r)
      }
      localized = true
    } catch (e) {
      console.warn('[itunes] localize failed:', e instanceof Error ? e.message : e)
    }
  }
  return { tracks: raws.map((r) => fromRaw(r, local.get(r.trackId), localized)), localized }
}

/** r: 카탈로그 스토어 결과, l: 같은 곡의 현지화 스토어 결과(있으면 표시명으로) */
function fromRaw(r: Raw, l?: Raw, cache = true): ItunesTrack {
  const title = l?.trackName ?? r.trackName
  const artist = l?.artistName ?? r.artistName
  const t: ItunesTrack = {
    itunesId: r.trackId,
    artistId: r.artistId ?? l?.artistId ?? null,
    title,
    artist,
    album: l?.collectionName ?? r.collectionName ?? null,
    genre: r.primaryGenreName ?? l?.primaryGenreName ?? null,
    durationMs: r.trackTimeMillis ?? l?.trackTimeMillis ?? null,
    artworkUrl: artwork(r.artworkUrl100 ?? l?.artworkUrl100),
    releaseDate: r.releaseDate ?? null,
    altTitle: r.trackName !== title ? r.trackName : null,
    altArtist: r.artistName !== artist ? r.artistName : null,
  }
  // 현지화 못 한 결과는 id 캐시에 넣지 않는다 → 큐에 넣을 때 lookup이 한글 표기로 다시 받음
  if (cache) trackCache.set(String(t.itunesId), t)
  return t
}

export function searchSongs(term: string, limit = 30, signal?: AbortSignal): Promise<ItunesTrack[]> {
  const q = term.trim()
  if (!q) return Promise.resolve([])
  const key = `${limit}:${q.toLowerCase()}`
  const hit = searchCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`search:${key}`, async () => {
    const raws = await call('search', { term: q, media: 'music', entity: 'song', country: env.itunesCountry, limit: String(limit) }, { ...URGENT, signal })
    const { tracks, localized } = await localize(raws)
    searchCache.set(key, tracks, localized ? undefined : 60_000)
    return tracks
  })
}

/**
 * 추천 재료 (아티스트 곡 · 이름 → 아티스트 · 곡 검색)는 카탈로그 표기 그대로 모은다: 한글 표기는 고른 곡에만 한 번에 입힌다 (localizeTracks).
 * 재료마다 현지화를 한 번씩 더 물으면 차가운 추천 한 번이 iTunes 12회(그중 5회가 현지화)라, 분당 20회 중 추천 몫(12회)을 혼자 다 썼다 (2026-12)
 */
const sameStore = () => env.itunesLocaleCountry === env.itunesCountry
const catalog = (raws: Raw[]) => raws.map((r) => fromRaw(r, undefined, sameStore()))

/** 추천 재료용 곡 검색 결과 (못 찾음 = 빈 목록도 기억) */
const softSearchCache = new TtlCache<ItunesTrack[]>(KEEP_MS, 10_000)

/** 이미 찾아본 검색어면 그 결과 (빈 목록 = 못 찾음), 아니면 undefined. 추천이 새로 물을 곡 수를 세는 데 쓴다 */
export const cachedSoftSearch = (term: string) => softSearchCache.get(term.trim().toLowerCase())

/**
 * 추천 재료용 곡 검색 여러 개 ('아티스트 제목', discover/radio.ts): 검색어 하나에 요청 하나.
 * 사람 몫을 남기고 뒤로 서며, 붐비거나 실패한 검색어는 결과에서 빠진다 (줄 세워 두었다가 한가할 때). 결과는 일주일 (DB에도)
 */
export async function searchSongsSoft(terms: string[], limit = 5, want: TakeOptions = BACKGROUND): Promise<Map<string, ItunesTrack[]>> {
  const out = new Map<string, ItunesTrack[]>()
  const ask: string[] = []
  for (const t of new Set(terms.map((x) => x.trim()).filter(Boolean))) {
    const hit = cachedSoftSearch(t)
    if (hit) out.set(t, hit)
    else ask.push(t)
  }
  await Promise.all(
    ask.map(async (term) => {
      const key = term.toLowerCase()
      try {
        const list = catalog(await call('search', { term, media: 'music', entity: 'song', country: env.itunesCountry, limit: String(limit) }, want))
        const ttl = list.length ? KEEP_MS : KEEP_MISS_MS
        softSearchCache.set(key, list, ttl)
        void persist(`soft|${key}`, list, ttl)
        out.set(term, list)
      } catch (e) {
        if (!(e instanceof RateLimitedError)) console.warn('[itunes] soft search failed:', e instanceof Error ? e.message : e)
        if (want !== WARM) defer(`soft|${key}`, () => searchSongsSoft([term], limit, WARM))
      }
    }),
  )
  return out
}

/**
 * 고른 곡에 한글 표기를 입힌다 (DB에 없는 곡만, 한 번에 lookup 1회). 이미 입힌 곡(id 캐시)은 그대로, 붐비거나 실패하면 카탈로그 표기.
 * 입힌 곡은 id 캐시에 들어가 큐에 넣을 때 다시 묻지 않는다
 */
export async function localizeTracks(list: ItunesTrack[], want: TakeOptions = BACKGROUND): Promise<ItunesTrack[]> {
  if (sameStore()) return list
  const need = [...new Set(list.filter((t) => !trackCache.get(String(t.itunesId))).map((t) => t.itunesId))]
  const local = new Map<number, Raw>()
  if (need.length) {
    try {
      for (const r of await call('lookup', { id: need.slice(0, 200).join(','), country: env.itunesLocaleCountry }, want)) local.set(r.trackId, r)
    } catch (e) {
      if (!(e instanceof RateLimitedError)) console.warn('[itunes] localize failed:', e instanceof Error ? e.message : e)
      return list.map((t) => trackCache.get(String(t.itunesId)) ?? t)
    }
  }
  return list.map((t) => {
    const hit = trackCache.get(String(t.itunesId))
    if (hit) return hit
    const l = local.get(t.itunesId)
    const title = l?.trackName ?? t.title
    const artist = l?.artistName ?? t.artist
    const done: ItunesTrack = {
      ...t,
      title,
      artist,
      album: l?.collectionName ?? t.album,
      altTitle: title !== t.title ? t.title : t.altTitle,
      altArtist: artist !== t.artist ? t.artist : t.altArtist,
    }
    trackCache.set(String(done.itunesId), done)
    return done
  })
}

/** id 목록 조회. 캐시에 없는 것만 한 번에(최대 200개) 묻는다. */
export async function lookup(ids: number[]): Promise<Map<number, ItunesTrack>> {
  const out = new Map<number, ItunesTrack>()
  const missing: number[] = []
  for (const id of new Set(ids)) {
    const hit = trackCache.get(String(id))
    if (hit) out.set(id, hit)
    else missing.push(id)
  }
  for (let i = 0; i < missing.length; i += 200) {
    const chunk = missing.slice(i, i + 200)
    const tracks = await once(`lookup:${chunk.join(',')}`, async () =>
      // DB에 저장될 이름이라 현지화도 조금 더 기다려 준다
      localize(await call('lookup', { id: chunk.join(','), country: env.itunesCountry }, { ...URGENT, maxWaitMs: 15_000 }), URGENT).then((r) => r.tracks),
    )
    for (const t of tracks) out.set(t.itunesId, t)
  }
  // 한국 전용 발매곡(국내 차트에 꽤 있음)은 카탈로그(US)에 없다 → 현지화 스토어에서 직접
  const stillMissing = missing.filter((id) => !out.has(id))
  if (stillMissing.length && env.itunesLocaleCountry !== env.itunesCountry) {
    for (let i = 0; i < stillMissing.length; i += 200) {
      const chunk = stillMissing.slice(i, i + 200)
      const raws = await once(`lookup-local:${chunk.join(',')}`, () =>
        call('lookup', { id: chunk.join(','), country: env.itunesLocaleCountry }, { ...URGENT, maxWaitMs: 15_000 }),
      )
      for (const r of raws) out.set(r.trackId, fromRaw(r))
    }
  }
  return out
}

/** 아티스트의 곡들 (추천용, 카탈로그 표기). iTunes가 인기순에 가깝게 돌려준다. 요청 1회 */
export function artistSongs(artistId: number, limit = 20, want: TakeOptions = BACKGROUND): Promise<ItunesTrack[]> {
  const key = `${artistId}:${limit}`
  const hit = artistCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`artist:${key}`, async () => {
    let tracks: ItunesTrack[]
    try {
      tracks = catalog(await call('lookup', { id: String(artistId), entity: 'song', limit: String(limit), country: env.itunesCountry }, want))
    } catch (e) {
      if (want !== WARM) defer(`artist|${key}`, () => artistSongs(artistId, limit, WARM))
      throw e
    }
    const ttl = tracks.length ? KEEP_MS : KEEP_MISS_MS
    artistCache.set(key, tracks, ttl)
    void persist(`artist|${key}`, tracks, ttl)
    return tracks
  })
}

export interface ArtistSongs {
  artistId: number
  songs: ItunesTrack[]
}
/** 이름 → 그 아티스트의 곡. 못 찾은 이름(null)도 기억한다 */
const byNameCache = new TtlCache<ArtistSongs | null>(KEEP_MS, 5000)

/** 이미 알아본 이름이면 그 결과 (null = 못 찾음), 아니면 undefined. 추천이 새로 물을 이름 수를 세는 데 쓴다 */
export const cachedArtistSongs = (name: string) => byNameCache.get(name.trim().toLowerCase())

/**
 * 아티스트 이름 → 그 아티스트의 인기곡 (추천의 '비슷한 아티스트'용, 카탈로그 표기). 이름으로 곡을 찾아(1회) 결과 대부분이 한 아티스트면
 * 그 아티스트로 본다 — 표기가 달라도('볼빨간사춘기' ↔ 'BOL4') 맞고, 흔한 이름이라 여러 아티스트가 섞이면 버린다(null).
 * 사람 몫을 남기고 뒤로 서며, 붐비면 실패한다 (줄 세워 두었다가 한가할 때)
 */
export function artistSongsByName(name: string, want: TakeOptions = BACKGROUND): Promise<ArtistSongs | null> {
  const term = name.trim()
  const key = term.toLowerCase()
  if (!key) return Promise.resolve(null)
  const hit = byNameCache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  return once(`artistByName:${key}`, async () => {
    let raws: Raw[]
    try {
      raws = await call('search', { term, media: 'music', entity: 'song', attribute: 'artistTerm', country: env.itunesCountry, limit: '15' }, want)
    } catch (e) {
      if (want !== WARM) defer(`byName|${key}`, () => artistSongsByName(term, WARM))
      throw e
    }
    const counts = new Map<number, number>()
    for (const r of raws) if (r.artistId) counts.set(r.artistId, (counts.get(r.artistId) ?? 0) + 1)
    const best = [...counts].sort((a, b) => b[1] - a[1])[0]
    const found = !best || best[1] < Math.max(2, raws.length * 0.6) ? null : { artistId: best[0], songs: catalog(raws.filter((r) => r.artistId === best[0])) }
    const ttl = found ? KEEP_MS : KEEP_MISS_MS
    byNameCache.set(key, found, ttl)
    void persist(`byName|${key}`, found, ttl)
    return found
  })
}

// ---------------------------------------------------------------- 추천 재료: DB에 남기기 · 한가할 때 받기

let persistWarned = false
async function persist(key: string, value: unknown, ttlMs: number) {
  const expiresAt = new Date(Date.now() + ttlMs)
  try {
    await db
      .insert(itunesCache)
      .values({ key, value: { v: value }, expiresAt })
      .onConflictDoUpdate({ target: itunesCache.key, set: { value: { v: value }, expiresAt } })
  } catch (e) {
    if (!persistWarned) console.warn('[itunes] cache persist failed:', e instanceof Error ? e.message : e)
    persistWarned = true
  }
}

let loaded: Promise<void> | null = null
/** DB에 남겨 둔 추천 재료를 메모리 캐시로 (서버가 뜰 때 한 번 · 추천이 처음 부를 때). 실패해도 추천은 그냥 돈다 */
export function loadItunesCache(): Promise<void> {
  loaded ??= (async () => {
    try {
      const now = Date.now()
      await db.delete(itunesCache).where(lt(itunesCache.expiresAt, new Date(now)))
      const rows = await db.select().from(itunesCache).orderBy(asc(itunesCache.expiresAt))
      for (const r of rows) {
        const ttl = r.expiresAt.getTime() - now
        if (ttl <= 0) continue
        const bar = r.key.indexOf('|')
        const kind = r.key.slice(0, bar)
        const k = r.key.slice(bar + 1)
        const v = (r.value as { v: unknown }).v
        if (kind === 'artist') artistCache.set(k, v as ItunesTrack[], ttl)
        else if (kind === 'soft') softSearchCache.set(k, v as ItunesTrack[], ttl)
        else if (kind === 'byName') byNameCache.set(k, v as ArtistSongs | null, ttl)
      }
      if (rows.length) console.log(`[itunes] 추천 재료 캐시 ${rows.length}개를 DB에서 읽음`)
    } catch (e) {
      console.warn('[itunes] cache load failed:', e instanceof Error ? e.message : e)
    }
  })()
  return loaded
}

/**
 * 한가할 때 할 일: 못 받은 추천 재료(key) · 들은 곡의 재료 모으기(seed, discover/warm.ts). 최근 것부터 하나씩,
 * WARM 줄 몫이 있을 때만. 한도에 걸려 덜 끝난 일은 남겨 두었다가 다시 (tries번까지)
 */
interface Job {
  at: number
  run: () => Promise<unknown>
  ttlMs: number
  tries: number
  maxTries: number
  /** 시작하려면 WARM 줄에 이만큼 자리가 있어야 */
  room: number
}
const pending = new Map<string, Job>()
const PENDING_MAX = 400
const PENDING_TTL_MS = 30 * 60_000
let warmOn = Bun.env.ITUNES_WARM !== '0'
let warmTimer: ReturnType<typeof setTimeout> | null = null
let warmBusy = false

function defer(key: string, run: () => Promise<unknown>) {
  deferJob(key, run)
}

/** 한가할 때 할 일을 줄에 (같은 key면 하나로, 맨 뒤 = 다음 차례로) */
export function deferJob(key: string, run: () => Promise<unknown>, o: { ttlMs?: number; maxTries?: number; room?: number } = {}) {
  const cur = pending.get(key)
  pending.delete(key)
  pending.set(key, { at: Date.now(), run, ttlMs: o.ttlMs ?? PENDING_TTL_MS, tries: cur?.tries ?? 0, maxTries: o.maxTries ?? 3, room: o.room ?? 2 })
  while (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value!)
  kickWarm(0)
}

function kickWarm(delay: number) {
  if (!warmOn || warmTimer || warmBusy || !pending.size) return
  warmTimer = setTimeout(() => void pumpWarm(), delay)
}

async function pumpWarm() {
  warmTimer = null
  if (warmBusy) return
  warmBusy = true
  try {
    while (pending.size && warmOn) {
      const [key, job] = [...pending].at(-1)!
      if (Date.now() - job.at > job.ttlMs) {
        pending.delete(key)
        continue
      }
      if (limiter.room(WARM) < job.room) break
      const missedBefore = itunesStats.limited.warm ?? 0
      try {
        await job.run()
      } catch (e) {
        if (!(e instanceof RateLimitedError)) {
          pending.delete(key) // 없는 곡 · 망 오류: 다음에 다시 필요하면 그때
          continue
        }
      }
      // 한도 때문에 덜 끝났으면 남겨 둔다 (다음엔 받은 건 캐시라 남은 것만 묻는다)
      if ((itunesStats.limited.warm ?? 0) > missedBefore && pending.get(key) === job && ++job.tries < job.maxTries) break
      if (pending.get(key) === job) pending.delete(key)
    }
  } finally {
    warmBusy = false
  }
  kickWarm(Math.max(50, Math.round(limiter.windowMs / 12)))
}

/** 줄에 남은 일 수 (로그 · 테스트) */
export const pendingWarm = () => pending.size

/** 테스트: 한도를 바꾸고(창 길이도) 메모리 캐시 · 줄 · 통계를 비운다 (재시작 흉내). warm: 줄의 일을 할지 */
export function _resetItunesForTest(o: { perMinute?: number; windowMs?: number; warm?: boolean } = {}) {
  limiter = new RateLimiter(o.perMinute ?? env.itunesPerMinute, o.windowMs ?? 60_000)
  for (const c of [searchCache, trackCache, artistCache, softSearchCache, byNameCache, linkCache, artistPageCache, albumPageCache]) c.clear()
  pending.clear()
  if (warmTimer) clearTimeout(warmTimer)
  warmTimer = null
  warmOn = o.warm ?? true
  loaded = null
  for (const m of [itunesStats.ok, itunesStats.limited]) for (const k of Object.keys(m)) delete m[k]
}

// ---------------------------------------------------------------- 아티스트 · 앨범 화면

export interface ItunesAlbum {
  collectionId: number
  title: string
  artist: string
  artistId: number | null
  artworkUrl: string | null
  releaseDate: string | null
  trackCount: number | null
}

const isAlbum = (r: RawResult): r is RawResult & { collectionId: number; collectionName: string } =>
  r.wrapperType === 'collection' && !!r.collectionId && !!r.collectionName

const albumOf = (r: RawResult & { collectionId: number; collectionName: string }, local?: RawResult): ItunesAlbum => ({
  collectionId: r.collectionId,
  title: local?.collectionName ?? r.collectionName,
  artist: local?.artistName ?? r.artistName ?? '',
  artistId: r.artistId ?? null,
  artworkUrl: artwork(r.artworkUrl100),
  releaseDate: r.releaseDate ?? null,
  trackCount: r.trackCount ?? null,
})

/** 앨범 표기도 현지화 ('LOVE DIVE' 앨범의 한글 이름 등). 실패하면 카탈로그 표기 (localized=false: 오래 캐시하지 않는다) */
async function localAlbums(ids: number[]): Promise<{ albums: Map<number, RawResult>; localized: boolean }> {
  const albums = new Map<number, RawResult>()
  if (!ids.length || env.itunesLocaleCountry === env.itunesCountry) return { albums, localized: true }
  try {
    for (const r of await callAll('lookup', { id: ids.slice(0, 200).join(','), country: env.itunesLocaleCountry }, SOFT)) {
      if (isAlbum(r)) albums.set(r.collectionId, r)
    }
    return { albums, localized: true }
  } catch (e) {
    console.warn('[itunes] album localize failed:', e instanceof Error ? e.message : e)
    return { albums, localized: false }
  }
}

const linkCache = new TtlCache<{ artistId: number | null; collectionId: number | null }>(24 * 60 * 60_000, 5000)
const artistPageCache = new TtlCache<{ name: string; songs: ItunesTrack[]; albums: ItunesAlbum[] }>(6 * 60 * 60_000, 300)
const albumPageCache = new TtlCache<{ album: ItunesAlbum; songs: ItunesTrack[] }>(24 * 60 * 60_000, 500)

/** 곡 → 그 곡의 아티스트·앨범 id (곡 메뉴의 '아티스트'·'앨범으로'). 카탈로그에 없으면 현지화 스토어에서 */
export function trackLinks(itunesId: number) {
  const key = String(itunesId)
  const hit = linkCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`links:${key}`, async () => {
    let [r] = await call('lookup', { id: key, country: env.itunesCountry }, URGENT)
    if (!r && env.itunesLocaleCountry !== env.itunesCountry) [r] = await call('lookup', { id: key, country: env.itunesLocaleCountry }, URGENT)
    const links = { artistId: r?.artistId ?? null, collectionId: r?.collectionId ?? null }
    if (r) linkCache.set(key, links)
    return links
  })
}

/** 아티스트 화면: 인기곡(iTunes 순서) + 앨범(최신순). 한국 전용 아티스트는 현지화 스토어에서 */
export function artistPage(artistId: number) {
  const key = String(artistId)
  const hit = artistPageCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`artist-page:${key}`, async () => {
    let store = env.itunesCountry
    let songRaws = await call('lookup', { id: key, entity: 'song', limit: '50', country: store }, URGENT)
    if (!songRaws.length && env.itunesLocaleCountry !== env.itunesCountry) {
      store = env.itunesLocaleCountry
      songRaws = await call('lookup', { id: key, entity: 'song', limit: '50', country: store }, URGENT)
    }
    const albumRaws = (await callAll('lookup', { id: key, entity: 'album', limit: '50', country: store }, URGENT)).filter(isAlbum)
    const [{ tracks, localized }, local] = await Promise.all([
      store === env.itunesCountry ? localize(songRaws, URGENT) : Promise.resolve({ tracks: songRaws.map((r) => fromRaw(r)), localized: true }),
      store === env.itunesCountry ? localAlbums(albumRaws.map((a) => a.collectionId)) : Promise.resolve({ albums: new Map<number, RawResult>(), localized: true }),
    ])
    // 이 아티스트가 주인공인 곡만 (피처링으로 들어간 남의 곡은 뺀다), 같은 곡의 다른 발매본은 하나만
    const own = tracks.filter((t) => t.artistId === artistId)
    const seen = new Set<string>()
    const songs = (own.length ? own : tracks).filter((t) => {
      const k = `${t.title.toLowerCase()}|${Math.round((t.durationMs ?? 0) / 2000)}`
      return !seen.has(k) && (seen.add(k), true)
    })
    const albums = albumRaws
      .filter((a) => a.artistId === artistId)
      .map((a) => albumOf(a, local.albums.get(a.collectionId)))
      .sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
    const name = own[0]?.artist ?? albums[0]?.artist ?? tracks[0]?.artist ?? ''
    const page = { name, songs: songs.slice(0, 30), albums }
    artistPageCache.set(key, page, localized && local.localized ? undefined : 60_000)
    return page
  })
}

/** 앨범 화면: 앨범 정보 + 수록곡 (디스크·트랙 순서) */
export function albumPage(collectionId: number) {
  const key = String(collectionId)
  const hit = albumPageCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`album-page:${key}`, async () => {
    let store = env.itunesCountry
    let all = await callAll('lookup', { id: key, entity: 'song', country: store }, URGENT)
    if (!all.some(isAlbum) && env.itunesLocaleCountry !== env.itunesCountry) {
      store = env.itunesLocaleCountry
      all = await callAll('lookup', { id: key, entity: 'song', country: store }, URGENT)
    }
    const head = all.find(isAlbum)
    if (!head) return null
    const raws = all.filter(isSong).sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
    const [{ tracks, localized }, local] = await Promise.all([
      store === env.itunesCountry ? localize(raws, URGENT) : Promise.resolve({ tracks: raws.map((r) => fromRaw(r)), localized: true }),
      store === env.itunesCountry ? localAlbums([head.collectionId]) : Promise.resolve({ albums: new Map<number, RawResult>(), localized: true }),
    ])
    const page = { album: albumOf(head, local.albums.get(head.collectionId)), songs: tracks }
    albumPageCache.set(key, page, localized && local.localized ? undefined : 60_000)
    return page
  })
}
