/**
 * Deezer 아티스트 라디오 → 추천 후보 (sources/deezer.ts). '그 아티스트를 듣는 사람들이 함께 듣는 곡'이라
 * 장르 이름이 아니라 실제로 같이 듣는 흐름에서 온다 — 처음 듣는 곡의 재료. 아티스트 단위다 (곡 단위 라디오는 Deezer에 없다).
 *
 * 후보 풀은 넓게: 최근 시드(아티스트 셋까지)의 라디오 + 그 아티스트마다 Deezer '비슷한 아티스트' RELATED명의 라디오 (아티스트 하나에
 * 25곡이라 풀은 수백 곡. Deezer 요청은 싸고 캐시한다). 곡마다 '라디오에 나온 무게'를 더한다: 시드 라디오 1, 비슷한 아티스트 라디오 0.3
 * (한 다리 건넌 아티스트라 약하게: 평가에서 0.5면 시드 쪽 곡을 밀어냈다). 여러 라디오에 나온 곡이 위로, 같은 무게면 Deezer 인기(rank)순
 * (라디오는 부를 때마다 섞여 나와 순서엔 뜻이 없다). 풀을 좁히는 건 iTunes(분당 한도)라서
 * 무게 · Deezer 인기순으로 앞쪽 몇 곡만 iTunes 곡으로 바꾼다 (아래 3). 나머지는 다음 추천 때, 바꾼 곡은 하루 동안 공짜.
 * Deezer 곡을 우리 곡(iTunes)으로 잇는 순서, 요청이 적은 것부터:
 *  1) DB에 있는 곡: 아티스트(두 표기)·제목이 같으면 (요청 0)
 *  2) 이미 알아본 아티스트의 곡(cachedArtistSongs, '비슷한 아티스트'가 채운 것) 안에서 (요청 0)
 *  3) 곡 하나씩 '아티스트 제목'으로 iTunes 검색: 한 번에 newTracks곡까지만 (두 라디오에 다 나온 곡부터, 나머지는 다음 추천 때.
 *     찾아본 곡은 못 찾음까지 하루 동안 공짜). 아티스트 인기곡 안에서 찾으면 라디오 곡의 34%만 잇지만 곡 검색은 70% (50곡, 2026-12)
 * 시드 아티스트 본인 곡은 뺀다 (같은 아티스트 곡은 다른 재료가 맡는다). 반주·라이브·리믹스는 원곡과 잇지 않는다
 */
import { inArray, or, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { tracks } from '../db/schema.ts'
import { normalize } from '../match/score.ts'
import { artistRadio, deezerArtistId, deezerRelated, type RadioTrack } from '../sources/deezer.ts'
import type { TakeOptions } from '../sources/http.ts'
import { cachedArtistSongs, cachedSoftSearch, type ItunesTrack, searchSongsSoft } from '../sources/itunes.ts'
import { nameVariants } from '../sources/ytmusic.ts'

export interface RadioSeed {
  artist: string
  altArtist: string | null
  artistId: number | null
}

export interface RadioHits {
  /** DB에 있는 곡 (trackId) · 라디오에 나온 무게 · 풀 안의 Deezer 인기 (0~1, 1이 가장 인기) */
  known: { trackId: number; count: number; pop: number }[]
  /** iTunes에서 찾은 곡 · 라디오에 나온 무게 · 풀 안의 Deezer 인기 */
  found: { track: ItunesTrack; count: number; pop: number }[]
  /**
   * DB에 있는, 라디오에 나온 아티스트의 다른 곡 (라디오 곡 자체는 아님) · 그 아티스트가 라디오들에 나온 무게.
   * iTunes 없이 새 곡 후보를 넓힌다 (한도가 바닥나면 found가 비어서)
   */
  sameArtist: { trackId: number; weight: number; artist: string }[]
  /** 후보 풀 크기 (라디오들에 나온 서로 다른 곡, 시드 아티스트 본인 곡 빼고) · 부른 라디오 수 · 이번에 iTunes에 물은 곡 수 */
  total: number
  radios: number
  asked: number
}

/** 시드 아티스트마다 라디오를 함께 모을 Deezer '비슷한 아티스트' 수 */
const RELATED = 3
/** 비슷한 아티스트 라디오에 나온 곡의 무게 (시드 라디오는 1) */
const RELATED_WEIGHT = 0.3

const lower = (s: string) => s.trim().toLowerCase()
const VERSION = /\b(inst|instrumental|live|remix|acoustic|sped up|slowed|mr|karaoke)\b/

/** 제목이 같은 곡인가: 정규화(feat·prod 괄호 빼고)해서 같거나, 한쪽이 다른 쪽 앞부분('Square' ↔ 'Square (2017)') */
export function sameTitle(a: string, b: string | null | undefined): boolean {
  if (!b) return false
  const x = normalize(a)
  const y = normalize(b)
  if (!x || !y) return false
  if (VERSION.test(x) !== VERSION.test(y)) return false
  if (x === y) return true
  const [s, l] = x.length <= y.length ? [x, y] : [y, x]
  return s.length >= 4 && l.startsWith(`${s} `)
}

export async function radioSongs(
  seeds: RadioSeed[],
  opts: {
    /** 시간 예산 안에 온 것만 (실패·시간 초과면 fallback) */
    inTime: <T>(p: Promise<T>, fallback: T) => Promise<T>
    /** 처음 보는 곡을 iTunes에 몇 곡까지 물을지 */
    newTracks: number
    /** 그 곡 검색을 어느 줄로 (sources/itunes.ts: 기본 BACKGROUND, 모아 둔 것만이면 CACHE_ONLY, 한가할 때 WARM) */
    want?: TakeOptions
  },
): Promise<RadioHits> {
  const empty: RadioHits = { known: [], found: [], sameArtist: [], total: 0, radios: 0, asked: 0 }
  if (!seeds.length) return empty
  // 시드 아티스트 → Deezer 아티스트 → 그 라디오 + 비슷한 아티스트들의 라디오 (같은 아티스트는 한 번)
  const ids = [...new Set((await Promise.all(seeds.map((s) => opts.inTime(deezerArtistId([s.artist, s.altArtist]), null)))).filter((id): id is number => id !== null))]
  const related = await Promise.all(ids.map((id) => opts.inTime(deezerRelated(id, RELATED), [])))
  const weightOf = new Map<number, number>(ids.map((id) => [id, 1]))
  for (const list of related) for (const a of list) if (!weightOf.has(a.id)) weightOf.set(a.id, RELATED_WEIGHT)
  const radios = await Promise.all([...weightOf].map(async ([id, w]) => ({ w, tracks: await opts.inTime(artistRadio(id), []) })))
  const seedNames = new Set(seeds.flatMap((s) => [s.artist, s.altArtist]).flatMap((n) => (n ? nameVariants(n).map(lower) : [])))
  const seedIds = new Set(seeds.map((s) => s.artistId).filter((a): a is number => !!a))

  // 곡마다 라디오에 나온 무게 (같은 곡은 아티스트+제목으로)
  const pool = new Map<string, { t: RadioTrack; count: number; names: string[] }>()
  for (const radio of radios) {
    const seen = new Set<string>()
    for (const t of radio.tracks) {
      const names = nameVariants(t.artist).map(lower)
      if (names.some((n) => seedNames.has(n))) continue
      const key = `${names[0]}|${normalize(t.title)}`
      if (seen.has(key)) continue
      seen.add(key)
      const cur = pool.get(key) ?? { t, count: 0, names }
      cur.count += radio.w
      pool.set(key, cur)
    }
  }
  if (!pool.size) return empty
  const items = [...pool.values()]
  // 풀 안의 인기 순위 (0~1): 같은 무게면 많이 듣는 곡이 위로
  const byRank = [...items].sort((a, b) => a.t.rank - b.t.rank)
  const popOf = new Map(byRank.map((i, k) => [i, items.length > 1 ? k / (items.length - 1) : 1]))

  // 1) DB에 있는 곡
  const allNames = [...new Set(items.flatMap((i) => i.names))]
  const rows = await db
    .select({ id: tracks.id, title: tracks.title, altTitle: tracks.altTitle, artist: tracks.artist, altArtist: tracks.altArtist, artistId: tracks.artistId })
    .from(tracks)
    .where(or(inArray(sql`lower(${tracks.artist})`, allNames), inArray(sql`lower(${tracks.altArtist})`, allNames)))
  const known = new Map<number, { count: number; pop: number }>()
  const left: typeof items = []
  for (const i of items) {
    const row = rows.find(
      (r) =>
        (i.names.includes(lower(r.artist)) || (r.altArtist && i.names.includes(lower(r.altArtist)))) &&
        (sameTitle(i.t.title, r.title) || sameTitle(i.t.title, r.altTitle)),
    )
    if (row && !(row.artistId && seedIds.has(row.artistId))) {
      const cur = known.get(row.id)
      known.set(row.id, { count: (cur?.count ?? 0) + i.count, pop: Math.max(cur?.pop ?? 0, popOf.get(i)!) })
    }
    else if (!row) left.push(i)
  }
  // 라디오에 나온 아티스트의 다른 DB 곡: 아티스트마다 라디오들에 나온 무게 (같은 이름 표기 중 큰 쪽)
  const weightOfName = new Map<string, number>()
  for (const i of items) for (const n of i.names) weightOfName.set(n, (weightOfName.get(n) ?? 0) + i.count)
  const sameArtist: RadioHits['sameArtist'] = []
  for (const r of rows) {
    if (known.has(r.id) || (r.artistId && seedIds.has(r.artistId))) continue
    const w = Math.max(weightOfName.get(lower(r.artist)) ?? 0, r.altArtist ? (weightOfName.get(lower(r.altArtist)) ?? 0) : 0)
    if (w > 0) sameArtist.push({ trackId: r.id, weight: w, artist: lower(r.artist) })
  }

  // 2) 이미 알아본 아티스트의 곡 안에서 (요청 0)
  const found = new Map<number, RadioHits['found'][number]>()
  const take = (t: ItunesTrack, i: (typeof items)[number]) => {
    if (t.artistId && seedIds.has(t.artistId)) return
    // 같은 곡으로 이어진 항목('Fresh Air' · 'Fresh Air (feat. …)')은 하나로 (무게는 더해서)
    const cur = found.get(t.itunesId)
    if (cur) {
      cur.count += i.count
      cur.pop = Math.max(cur.pop, popOf.get(i)!)
    } else found.set(t.itunesId, { track: t, count: i.count, pop: popOf.get(i)! })
  }
  const matches = (i: (typeof items)[number], t: ItunesTrack) =>
    (sameTitle(i.t.title, t.title) || sameTitle(i.t.title, t.altTitle)) &&
    [t.artist, t.altArtist].some((a) => !!a && i.names.some((n) => lower(a) === n || normalize(a).includes(normalize(n))))
  const rest: typeof items = []
  for (const i of left) {
    const songs = i.names.map((n) => cachedArtistSongs(n)).find((c) => !!c)?.songs ?? []
    const t = songs.find((s) => sameTitle(i.t.title, s.title) || sameTitle(i.t.title, s.altTitle))
    if (t) take(t, i)
    else rest.push(i)
  }

  // 3) 곡 검색: 찾아본 곡은 그대로, 처음 보는 곡은 무게 · Deezer 인기순으로 newTracks곡까지
  const termOf = (i: (typeof items)[number]) => `${i.t.artist} ${i.t.title}`
  rest.sort((a, b) => b.count - a.count || b.t.rank - a.t.rank)
  const ask: string[] = []
  for (const i of rest) {
    const term = termOf(i)
    if (cachedSoftSearch(term) === undefined && ask.length < opts.newTracks) ask.push(term)
  }
  const searched = ask.length ? await opts.inTime(searchSongsSoft(ask, 5, opts.want), new Map<string, ItunesTrack[]>()) : new Map<string, ItunesTrack[]>()
  for (const i of rest) {
    const term = termOf(i)
    const t = (searched.get(term) ?? cachedSoftSearch(term) ?? []).find((t) => matches(i, t))
    if (t) take(t, i)
  }
  return {
    known: [...known].map(([trackId, k]) => ({ trackId, ...k })),
    found: [...found.values()],
    sameArtist,
    total: items.length,
    radios: radios.filter((r) => r.tracks.length).length,
    asked: ask.length,
  }
}
