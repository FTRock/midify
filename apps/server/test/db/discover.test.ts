import { beforeEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { env } from '../../src/env.ts'
import { db } from '../../src/db/client.ts'
import { likes, plays, sources, tracks, users, type UserSettings } from '../../src/db/schema.ts'
import { chart, chartFetch } from '../../src/discover/charts.ts'
import { recommend, tuning } from '../../src/discover/recommend.ts'
import { sameTitle } from '../../src/discover/radio.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { autofill, homeRecommendations } from '../../src/queue/autofill.ts'
import { addToQueue, setCursor, stateFor } from '../../src/queue/service.ts'
import { invalidateUser, updateUser, userById } from '../../src/users.ts'
import { DEEZER_ARTISTS, DEEZER_RADIO, DEEZER_RELATED, deezerDown, fakeAlbumId, fakeVideoId, itunesDown, netCalls, RELATED, rssFlaky } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

beforeEach(() => truncate('plays', 'jobs'))

const ago = (days: number) => new Date(Date.now() - days * 86_400_000)
const minutes = (at: Date, m: number) => new Date(at.getTime() + m * 60_000)

/** 재생 기록 하나. 기본은 끝까지 들음 (180초). skip이면 200초 곡을 35초만 듣고 넘김 */
async function play(userId: number, trackId: number, opts: { prev?: number; at?: Date; skip?: boolean } = {}) {
  await db.insert(plays).values({
    userId,
    trackId,
    prevTrackId: opts.prev ?? null,
    listenedSec: opts.skip ? 35 : 180,
    completed: !opts.skip,
    playedAt: opts.at ?? new Date(),
  })
}

/** 신호 스위치를 잠깐 바꿔 fn을 돌린다 */
async function withTuning<T>(change: Partial<typeof tuning>, fn: () => Promise<T>): Promise<T> {
  const saved = { ...tuning }
  Object.assign(tuning, change)
  try {
    return await fn()
  } finally {
    Object.assign(tuning, saved)
  }
}

const keys = (recs: { itunesId: number }[]) => recs.map((r) => r.itunesId)
/** 아티스트가 처음 나오는 자리 (없으면 끝) */
const firstOf = (recs: { artist: string }[], artist: string) => {
  const i = recs.findIndex((r) => r.artist === artist)
  return i < 0 ? recs.length : i
}

describe('차트 (Apple RSS)', () => {
  test('국가별 차트, 이미 아는 곡엔 trackId·상태를 붙이고 1시간 캐시', async () => {
    await ensureTracks([2001])
    const before = netCalls('rss.marketingtools.apple.com')
    const kr = await chart('kr', 5)
    expect(kr.entries.map((e) => e.itunesId)).toEqual([2001, 5001, 1001, 4001, 3001])
    expect(kr.entries[0]!.trackId).not.toBeNull()
    expect(kr.entries[1]).toMatchObject({ title: '봄날', artist: '방탄소년단', rank: 2, genre: 'K-Pop' })
    await chart('kr', 3)
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(1)
    await expect(chart('de')).rejects.toThrow('502')
  })

  test('RSS가 실패하면 마지막으로 받아둔 차트(디스크)를 쓴다', async () => {
    // gb는 가짜망에서 항상 502. 2시간 전에 받아둔 게 디스크에 있다고 치자
    const file = join(env.mediaDir, 'cache', 'charts', 'gb.json')
    await mkdir(dirname(file), { recursive: true })
    const at = Date.now() - 2 * 3_600_000
    await Bun.write(file, JSON.stringify({ at, entries: [{ rank: 1, itunesId: 4001, title: 'Shape of You', artist: 'Ed Sheeran', album: null, durationMs: null, artworkUrl: null, genre: 'Pop', releaseDate: null }] }))
    const before = netCalls('rss.marketingtools.apple.com')
    const gb = await chart('gb')
    expect(gb.updatedAt).toBe(new Date(at).toISOString())
    expect(gb.entries.map((e) => e.itunesId)).toEqual([4001])
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3) // 5xx라 몇 번 더 받아봤다

    // 방금 다 실패했으니 한동안은 다시 안 두드리고 옛것을 바로 준다
    const t0 = performance.now()
    expect((await chart('gb', 10, { background: true })).entries).toHaveLength(1)
    expect((await chart('gb')).entries).toHaveLength(1)
    expect(performance.now() - t0).toBeLessThan(200)
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3)
  })

  test('RSS가 504를 주면 다시 받아본다', async () => {
    rssFlaky.fail = 2
    const before = netCalls('rss.marketingtools.apple.com')
    const au = await chart('au')
    expect(au.entries.map((e) => e.itunesId)).toEqual([3001, 4001])
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3)
    expect(rssFlaky.fail).toBe(0)
  })

  test('받아 둔 게 없는 나라를 처음 열 때 RSS가 느리면 오래 안 기다리고 빈 차트, 받는 건 뒤에서 마저', async () => {
    const wait = chartFetch.firstWaitMs
    chartFetch.firstWaitMs = 100
    rssFlaky.delayMs = 400
    try {
      const t0 = performance.now()
      expect((await chart('ca')).entries).toEqual([])
      expect(performance.now() - t0).toBeLessThan(300)
      await Bun.sleep(400)
      expect((await chart('ca')).entries.map((e) => e.itunesId)).toEqual([4002])
    } finally {
      chartFetch.firstWaitMs = wait
      rssFlaky.delayMs = 0
    }
  })
})

describe('추천', () => {
  test('이 곡 다음에 내가 이어 들은 곡이 1순위 (flow). 다른 사람 기록은 쓰지 않는다', async () => {
    const [lilac, ditto, lights] = await ensureTracks([1001, 2002, 3001])
    const me = await freshUser('rme')
    for (let i = 0; i < 2; i++) {
      await play(me.id, lilac!, { at: ago(1) })
      await play(me.id, lights!, { prev: lilac, at: ago(1) })
    }
    // 다른 사람이 lilac 다음에 ditto를 아무리 들어도 내 추천엔 flow로 안 나온다
    const others = await Promise.all([freshUser('ra'), freshUser('rb'), freshUser('rc')])
    for (const o of others) await play(o.id, ditto!, { prev: lilac, at: ago(1) })
    const recs = await recommend(me, { seeds: [lilac!], limit: 8 })
    expect(recs[0]).toMatchObject({ itunesId: 3001, reason: 'flow' })
    expect(recs.find((r) => r.itunesId === 2002)?.reason).not.toBe('flow')
    // 시드 자신은 안 나오고, 같은 아티스트(아이유) 곡이 artist 이유로 섞인다
    expect(recs.some((r) => r.itunesId === 1001)).toBe(false)
    expect(recs.some((r) => r.reason === 'artist' && r.artist === '아이유')).toBe(true)
    // 아티스트당 최대 2곡
    const perArtist = new Map<string, number>()
    for (const r of recs) perArtist.set(r.artist, (perArtist.get(r.artist) ?? 0) + 1)
    expect(Math.max(...perArtist.values())).toBeLessThanOrEqual(2)
    // 같은 노래의 다른 발매본은 하나만
    expect(recs.filter((r) => r.title === 'Celebrity')).toHaveLength(1)
  })

  test('제외 목록과 최근 3시간 내 들은 곡은 빼고, 데이터 없으면 차트로 채운다', async () => {
    const me = await freshUser('cold')
    const cold = await recommend(me, { seeds: [], limit: 5 })
    expect(cold.length).toBeGreaterThan(0)
    expect(cold.every((r) => r.reason === 'chart')).toBe(true)

    const [hype] = await ensureTracks([2001])
    await play(me.id, hype!)
    const after = await recommend(me, { seeds: [], limit: 5 })
    expect(after.some((r) => r.itunesId === 2001)).toBe(false)

    const [spring] = await ensureTracks([5001])
    const ex = await recommend(me, { seeds: [], exclude: [spring!], limit: 5 })
    expect(ex.some((r) => r.itunesId === 5001)).toBe(false)
  })

  test('비슷한 아티스트(YouTube Music) 곡이 similar로 섞이고, 시드와 장르가 같은 쪽이 앞선다', async () => {
    const [lilac] = await ensureTracks([1001])
    await db
      .insert(sources)
      .values({ trackId: lilac!, videoId: fakeVideoId(1001), title: 'Lilac', artists: 'IU', score: 90 })
      .onConflictDoUpdate({ target: sources.trackId, set: { videoId: fakeVideoId(1001) } })
    const me = await freshUser('similar')
    const recs = await recommend(me, { seeds: [lilac!], limit: 10 })
    const similar = recs.filter((r) => r.reason === 'similar')
    // 'NewJeans (뉴진스)' → iTunes 아티스트 NewJeans
    expect(similar.some((r) => r.artist === 'NewJeans')).toBe(true)
    // 시드 본인(아이유)은 비슷한 아티스트로 치지 않는다 (같은 아티스트 이유로만)
    expect(similar.some((r) => r.artist === '아이유')).toBe(false)
    // K-Pop(시드와 같음)인 NewJeans가 R&B/Soul인 The Weeknd보다 앞
    const nj = recs.findIndex((r) => r.artist === 'NewJeans')
    const wk = recs.findIndex((r) => r.artist === 'The Weeknd')
    if (wk >= 0) expect(nj).toBeLessThan(wk)
  })

  test('곡 영상의 관련 항목이 비어 오면 같은 아티스트의 다른 곡 영상, 그다음 거꾸로(나를 비슷하다고 한 아티스트)', async () => {
    const [freshStart, freshAir, echoOne, alone] = await ensureTracks([7301, 7302, 7311, 7321])
    const source = (trackId: number, itunesId: number) =>
      db
        .insert(sources)
        .values({ trackId, videoId: fakeVideoId(itunesId), title: 't', artists: 'a', score: 90 })
        .onConflictDoUpdate({ target: sources.trackId, set: { videoId: fakeVideoId(itunesId) } })
    // Fresh Start 영상은 관련 항목이 비어 온다(가짜망에 없음). 같은 아티스트의 Fresh Air 영상엔 Echo Crew
    await source(freshStart!, 7301)
    await source(freshAir!, 7302)
    const me = await freshUser('sim-fallback')
    const a = await recommend(me, { seeds: [freshStart!], limit: 10 })
    expect(a.some((r) => r.artist === 'Echo Crew' && r.reason === 'similar')).toBe(true)

    // Lone Star는 곡 하나뿐이고 영상도 비어 온다. Echo Crew 목록이 'Lone Star (론스타)'를 비슷하다고 했으니 거꾸로 Echo Crew
    await source(echoOne!, 7311)
    await source(alone!, 7321)
    await recommend(me, { seeds: [echoOne!], limit: 5 }) // Echo Crew 목록을 받아 둔다
    const b = await recommend(me, { seeds: [alone!], limit: 10 })
    expect(b.some((r) => r.artist === 'Echo Crew' && r.reason === 'similar')).toBe(true)
  })

  test('비슷한 아티스트를 어디서도 모르면 내가 들은 같은 장르 곡을 similar로 (다른 장르는 아님)', async () => {
    const [bloom, cat, dog] = await ensureTracks([7331, 7341, 7351])
    const me = await freshUser('sim-genre')
    await play(me.id, cat!, { at: ago(1) })
    await play(me.id, dog!, { at: ago(1) })
    const recs = await recommend(me, { seeds: [bloom!], limit: 10 })
    expect(recs.find((r) => r.itunesId === 7341)?.reason).toBe('similar')
    expect(recs.find((r) => r.itunesId === 7351)?.reason).not.toBe('similar')
  })

  test('홈 추천은 최근 들은 곡·좋아요를 시드로 쓴다', async () => {
    const me = await freshUser('home')
    const [ditto] = await ensureTracks([2002])
    await play(me.id, ditto!, { at: ago(1) })
    const recs = await homeRecommendations(me, 6)
    expect(recs.some((r) => r.artist === 'NewJeans' && r.reason === 'artist')).toBe(true)
    expect(recs.some((r) => r.itunesId === 2002)).toBe(false)
  })
})

describe('추천 신호 (내 기록만)', () => {
  test('세션: 시드를 들을 때 같은 세션(30분 안)에 함께 들은 곡도 flow로 — 바로 다음 곡이 아니어도. 다른 사람 세션은 안 쓴다', async () => {
    const [seed, between, later, stranger] = await ensureTracks([7401, 7402, 7403, 7404])
    const me = await freshUser('session')
    // 시드 → 4분 뒤 between → 8분 뒤 later. later의 바로 앞 곡은 시드가 아니다
    const t0 = ago(2)
    await play(me.id, seed!, { at: t0 })
    await play(me.id, between!, { prev: seed, at: minutes(t0, 4) })
    await play(me.id, later!, { prev: between, at: minutes(t0, 8) })
    const other = await freshUser('session-other')
    for (let i = 0; i < 3; i++) {
      await play(other.id, seed!, { at: ago(1 + i) })
      await play(other.id, stranger!, { prev: seed, at: minutes(ago(1 + i), 3) })
    }
    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(recs.find((r) => r.itunesId === 7403)?.reason).toBe('flow')
    expect(recs.find((r) => r.itunesId === 7404)?.reason).not.toBe('flow')
    // 끄면 바로 다음 곡(between)만 flow
    const off = await withTuning({ session: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(off.find((r) => r.itunesId === 7402)?.reason).toBe('flow')
    expect(off.find((r) => r.itunesId === 7403)?.reason).not.toBe('flow')
  })

  test('장르 관문: 감성 힙합을 듣는 중엔, 예전에 이어 듣던 메탈·락(flow)도 가까운 곡이 다 떨어지기 전엔 안 나온다', async () => {
    const [seed, moon, iron, garage] = await ensureTracks([7521, 7522, 7523, 7524])
    const me = await freshUser('genre-gate')
    // 예전 세션들: 시드 다음에 메탈을 세 번, 락을 두 번, 표기만 다른 힙합(힙합/랩)을 한 번. 메탈 아티스트도 많이 들었다
    for (let d = 2; d <= 4; d++) {
      const t0 = ago(d)
      await play(me.id, seed!, { at: t0 })
      await play(me.id, iron!, { prev: seed, at: minutes(t0, 4) })
      if (d <= 3) await play(me.id, garage!, { prev: iron, at: minutes(t0, 8) })
    }
    await play(me.id, seed!, { at: ago(5) })
    await play(me.id, moon!, { prev: seed, at: minutes(ago(5), 4) })
    for (let i = 0; i < 6; i++) await play(me.id, iron!, { at: ago(6 + i) })

    const far = new Set([7523, 7524])
    const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [seed!], limit: 5 }))
    expect(off.find((r) => r.itunesId === 7523)?.reason).toBe('flow')
    expect(off.findIndex((r) => r.itunesId === 7523)).toBeLessThan(off.findIndex((r) => r.itunesId === 7522))

    const on = await recommend(me, { seeds: [seed!], limit: 5 })
    expect(on.some((r) => far.has(r.itunesId))).toBe(false)
    expect(on[0]).toMatchObject({ itunesId: 7522, reason: 'flow' })

    // 가까운 후보를 다 써도 모자란 자리를 먼 곡으로 채우지 않는다 (목록이 짧아질 뿐)
    const all = await recommend(me, { seeds: [seed!], limit: 30 })
    expect(all.length).toBeGreaterThan(0)
    expect(all.some((r) => far.has(r.itunesId))).toBe(false)
    // 먼 곡은 많아야 한 곡 (가까운 후보가 하나도 없을 때만): 메탈만 이어 들은 사람
    const lonely = await freshUser('genre-gate-lonely')
    const [iron2] = await ensureTracks([7523])
    await play(lonely.id, seed!, { at: ago(3) })
    await play(lonely.id, iron2!, { prev: seed, at: minutes(ago(3), 4) })
    const only = await recommend(lonely, { seeds: [seed!], limit: 5 })
    expect(only.filter((r) => far.has(r.itunesId)).length).toBeLessThanOrEqual(1)
  })

  test('장르 관문: 장르를 모르는 YouTube 시드는 같은 아티스트의 다른 곡 장르로 본다', async () => {
    const [, iron] = await ensureTracks([7521, 7523])
    const [yt] = await db
      .insert(tracks)
      .values({ source: 'youtube', videoId: 'ytgenre0001', title: 'Unreleased Verse', artist: 'Soft Rhymes' })
      .returning({ id: tracks.id })
    const me = await freshUser('genre-yt')
    for (let d = 2; d <= 4; d++) {
      await play(me.id, yt!.id, { at: ago(d) })
      await play(me.id, iron!, { prev: yt!.id, at: minutes(ago(d), 4) })
    }
    const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [yt!.id], limit: 5 }))
    expect(off.find((r) => r.itunesId === 7523)?.reason).toBe('flow')
    const on = await recommend(me, { seeds: [yt!.id], limit: 5 })
    expect(on.some((r) => r.itunesId === 7523)).toBe(false)
  })

  test('장르 관문: 아티스트로도 모르는 YouTube 곡은 내가 앞뒤 30분 안에 함께 들은 곡들의 장르로 본다', async () => {
    const [seed, iron, garage, heavy] = await ensureTracks([7521, 7523, 7524, 7531])
    const [riff] = await db
      .insert(tracks)
      .values({ source: 'youtube', videoId: 'ytgenre0002', title: 'Night Riff', artist: 'Nobody Knows This Band' })
      .returning({ id: tracks.id })
    const me = await freshUser('genre-neighbors')
    // 이 YouTube 곡은 대개 메탈·락 사이에서 들었다
    for (let d = 2; d <= 4; d++) {
      await play(me.id, iron!, { at: ago(d) })
      await play(me.id, riff!.id, { prev: iron, at: minutes(ago(d), 4) })
      await play(me.id, d === 3 ? garage! : heavy!, { prev: riff!.id, at: minutes(ago(d), 8) })
    }
    // 그런데 힙합 시드 다음에 두 번 이어 들은 적이 있다 (flow)
    for (const d of [5, 6]) {
      await play(me.id, seed!, { at: ago(d) })
      await play(me.id, riff!.id, { prev: seed, at: minutes(ago(d), 4) })
    }
    const riffKey = -riff!.id
    const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [seed!], limit: 5 }))
    expect(off.find((r) => r.itunesId === riffKey)?.reason).toBe('flow')
    const on = await recommend(me, { seeds: [seed!], limit: 5 })
    expect(on.some((r) => r.itunesId === riffKey)).toBe(false)
  })

  test('장르 관문: 먼 후보가 많아도 바닥은 차트의 가까운 곡으로 채운다 (먼 곡만 붙지 않게)', async () => {
    const heavyIds = Array.from({ length: 12 }, (_, n) => 7531 + n)
    const [seed, ...heavy] = await ensureTracks([7521, ...heavyIds])
    const me = await freshUser('genre-floor')
    // 시드 다음에 메탈·하드 록 12곡을 이어 들은 적이 있다. 가까운 후보는 차트에만 있다 (K-Pop·R&B·Pop)
    for (const [i, h] of heavy.entries()) {
      const t0 = ago(2 + i)
      await play(me.id, seed!, { at: t0 })
      await play(me.id, h!, { prev: seed, at: minutes(t0, 4) })
    }
    const far = new Set(heavyIds)
    const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [seed!], limit: 5 }))
    expect(off.every((r) => far.has(r.itunesId))).toBe(true)
    const on = await recommend(me, { seeds: [seed!], limit: 5 })
    expect(on.length).toBe(5)
    expect(on.some((r) => far.has(r.itunesId))).toBe(false)
    expect(on.every((r) => r.reason === 'chart')).toBe(true)
  })

  test('Deezer 라디오: 시드 아티스트를 듣는 사람들이 함께 듣는 곡을 처음 듣는 곡으로 (DB 곡은 요청 없이, 아니면 iTunes 아티스트 곡에서)', async () => {
    // 시드는 이 테스트만 쓰는 아티스트로 (Deezer 아티스트 찾기는 못 찾음도 하루 기억한다)
    const [seed, moon] = await ensureTracks([7550, 7522])
    const me = await freshUser('radio')
    // 검색 맨 위는 라디오 없는 중복 프로필 (팬 12명): 이름이 같은 것 중 팬이 많은 쪽을 써야 한다
    DEEZER_ARTISTS.push(
      { id: 900_001, name: 'Wave Caller', nb_fan: 12 },
      { id: 900_002, name: 'Wave Caller', nb_fan: 5_000 },
      { id: 900_003, name: 'Radio Only', nb_fan: 3_000 },
    )
    // 풀은 넓게: 시드 라디오에 없는 곡도 비슷한 아티스트(Radio Only)의 라디오에서 온다
    DEEZER_RELATED[900_002] = [900_003]
    DEEZER_RADIO[900_003] = [{ title: 'Second Wind', artist: 'Radio Only' }]
    DEEZER_RADIO[900_002] = [
      { title: 'Moon Talk', artist: 'Quiet Bars' }, // DB에 있다
      { title: 'Fresh Air (feat. Somebody)', artist: 'Radio Only' }, // DB엔 없고 iTunes엔 있다
      { title: 'Calling Out', artist: 'Wave Caller' }, // 시드 아티스트 본인: 빼야 한다
      { title: 'Fresh Air (Instrumental)', artist: 'Radio Only' }, // 반주: 원곡과 잇지 않는다
      { title: 'Nowhere Song', artist: 'Ghost Artist' }, // iTunes에 없다
    ]
    try {
      const recs = await recommend(me, { seeds: [seed!], limit: 10 })
      expect(recs.find((r) => r.itunesId === 7522)).toMatchObject({ trackId: moon, reason: 'similar' })
      expect(recs.find((r) => r.itunesId === 7551)).toMatchObject({ reason: 'similar' })
      expect(recs.filter((r) => r.itunesId === 7551)).toHaveLength(1)
      // iTunes로 바꾸는 건 한 번에 3곡까지 (무게 순): 비슷한 아티스트 라디오 곡(무게 0.5)은 다음 추천 때
      expect(recs.some((r) => r.itunesId === 7552)).toBe(false)
      const again = await recommend(me, { seeds: [seed!], limit: 10 })
      expect(again.find((r) => r.itunesId === 7552)).toMatchObject({ reason: 'similar' })
      const off = await withTuning({ radio: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
      expect(off.some((r) => [7522, 7551, 7552].includes(r.itunesId))).toBe(false)
      // Deezer가 죽어도 나머지 재료로 (캐시에 없는 아티스트로: 위에서 물은 아티스트·라디오는 캐시에 있다)
      const [iron] = await ensureTracks([7523])
      deezerDown.on = true
      const calls = netCalls('api.deezer.com')
      const down = await recommend(me, { seeds: [iron!], limit: 10 })
      expect(netCalls('api.deezer.com')).toBeGreaterThan(calls)
      expect(down.length).toBeGreaterThan(0)
    } finally {
      deezerDown.on = false
      DEEZER_ARTISTS.length = 0
      delete DEEZER_RADIO[900_002]
      delete DEEZER_RADIO[900_003]
      delete DEEZER_RELATED[900_002]
    }
  })

  test('장르 관문: Instrumental(형식 이름)인 리듬 게임 곡을 듣는 중엔, iTunes가 막혀도 걸그룹 K-Pop(기록 · 차트) 대신 전자음악', async () => {
    const [seed, bit, neon, grid, drift, candy] = await ensureTracks([7561, 7562, 7563, 7564, 7565, 7566])
    const me = await freshUser('rhythm')
    // 이 곡은 대개 전자음악 사이에서 들었다 (즐겨 듣는 전자음악도 생긴다)
    for (let d = 2; d <= 5; d++) {
      const t0 = ago(d)
      await play(me.id, grid!, { at: t0 })
      await play(me.id, seed!, { prev: grid, at: minutes(t0, 4) })
      await play(me.id, drift!, { prev: seed, at: minutes(t0, 8) })
      await play(me.id, bit!, { prev: drift, at: minutes(t0, 12) })
    }
    // 그런데 이 곡 다음에 걸그룹 곡을 두 번 이어 들은 적이 있다 (flow)
    for (const d of [6, 7]) {
      await play(me.id, seed!, { at: ago(d) })
      await play(me.id, candy!, { prev: seed, at: minutes(ago(d), 4) })
    }
    // 비슷한 아티스트 이름은 아는데 (YouTube Music) iTunes가 막혀 곡을 못 받는다: DB의 그 아티스트 곡으로 버틴다
    RELATED[fakeVideoId(7561)] = ['Pulse Unit']
    await db.insert(sources).values({ trackId: seed!, videoId: fakeVideoId(7561), title: 't', artists: 'a', score: 90 }).onConflictDoNothing()
    itunesDown.on = true
    try {
      const recs = await recommend(me, { seeds: [seed!], exclude: [seed!], limit: 5 })
      const kpop = new Set([7566, 2001, 2002, 5001, 1001, 1004])
      expect(recs.some((r) => kpop.has(r.itunesId))).toBe(false)
      expect(recs.some((r) => r.itunesId === 7564 || r.itunesId === 7565)).toBe(true)
      void neon
      // 관문을 끄면 예전처럼 기록의 걸그룹 곡이 나온다
      const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [seed!], exclude: [seed!], limit: 5 }))
      expect(off.find((r) => r.itunesId === 7566)?.reason).toBe('flow')
    } finally {
      itunesDown.on = false
      delete RELATED[fakeVideoId(7561)]
    }
  })

  test('장르 관문: 곡 하나의 장르 이름보다 아티스트 전체 — Electronic으로 분류된 걸그룹 리믹스도 리듬 게임 곡 뒤에 안 붙는다', async () => {
    const [seed, bit, grid, remix] = await ensureTracks([7561, 7562, 7564, 7567])
    await ensureTracks([7566, 7568]) // 같은 걸그룹의 K-Pop 곡들 (DB에 있어야 아티스트 전체로 센다)
    const me = await freshUser('artist-family')
    for (let d = 2; d <= 4; d++) {
      const t0 = ago(d)
      await play(me.id, seed!, { at: t0 })
      await play(me.id, bit!, { prev: seed, at: minutes(t0, 4) })
      await play(me.id, grid!, { prev: bit, at: minutes(t0, 8) })
    }
    // 시드 다음에 리믹스를 두 번 이어 들은 적이 있다 (곡 장르로는 Electronic이라 가까워 보인다)
    for (const d of [5, 6]) {
      await play(me.id, seed!, { at: ago(d) })
      await play(me.id, remix!, { prev: seed, at: minutes(ago(d), 4) })
    }
    itunesDown.on = true
    try {
      const recs = await recommend(me, { seeds: [seed!], exclude: [seed!], limit: 5 })
      expect(recs.length).toBeGreaterThan(0)
      expect(recs.some((r) => r.trackId === remix)).toBe(false)
      // 관문을 끄면 기록대로 나온다
      const off = await withTuning({ genreGate: false }, () => recommend(me, { seeds: [seed!], exclude: [seed!], limit: 5 }))
      expect(off.some((r) => r.trackId === remix)).toBe(true)
    } finally {
      itunesDown.on = false
    }
  })

  test('자동 재생 새 곡: iTunes가 막혀도 DB의 안 들은 곡(같은 아티스트 · 라디오에 나온 아티스트)으로, 셋 중 들은 곡은 하나까지', async () => {
    const [seed, mine, ghost1, ghost2, pulse1, pulse2, rhythm] = await ensureTracks([7571, 7572, 7573, 7574, 7564, 7565, 7562])
    const me = await freshUser('fresh-autoplay')
    // 들은 곡만 잔뜩: 시드 다음에 Pulse Unit · Rhythm Maker 곡을 늘 이어 들었다
    for (let d = 2; d <= 8; d++) {
      const t0 = ago(d)
      await play(me.id, seed!, { at: t0 })
      await play(me.id, pulse1!, { prev: seed, at: minutes(t0, 4) })
      await play(me.id, pulse2!, { prev: pulse1, at: minutes(t0, 8) })
      await play(me.id, rhythm!, { prev: pulse2, at: minutes(t0, 12) })
    }
    // Deezer: 시드 아티스트 라디오에 Grid Ghost의 (DB에 없는) 곡이 나온다 → Grid Ghost의 다른 DB 곡이 후보
    DEEZER_ARTISTS.push({ id: 900_101, name: 'Neon Drive', nb_fan: 5000 }, { id: 900_102, name: 'Grid Ghost', nb_fan: 3000 })
    DEEZER_RADIO[900_101] = [{ title: 'Phantom Lane', artist: 'Grid Ghost' }]
    const heard = new Set([pulse1, pulse2, rhythm])
    itunesDown.on = true
    try {
      const recs = await recommend(me, { seeds: [seed!], exclude: [seed!], limit: 6, familiarMax: 1 / 3 })
      const top = recs.slice(0, 3)
      expect(top.filter((r) => heard.has(r.trackId!)).length).toBeLessThanOrEqual(1)
      expect(recs.find((r) => r.trackId === mine)?.reason).toBe('artist')
      expect(recs.some((r) => r.trackId === ghost1 || r.trackId === ghost2)).toBe(true)
      // 비율을 정하지 않으면 (홈 화면) 내 요즘 비율대로: 들은 곡이 더 많을 수 있다
      const loose = await recommend(me, { seeds: [seed!], exclude: [seed!], limit: 6 })
      expect(loose.slice(0, 3).filter((r) => heard.has(r.trackId!)).length).toBeGreaterThanOrEqual(top.filter((r) => heard.has(r.trackId!)).length)
    } finally {
      itunesDown.on = false
    }
  })

  test('Deezer 라디오 제목 잇기: feat·prod는 무시, 앞부분이 같으면 같은 곡, 반주·라이브·리믹스는 다른 곡', () => {
    expect(sameTitle('Fresh Air (feat. Somebody)', 'Fresh Air')).toBe(true)
    expect(sameTitle('Enough (prod. APRO)', 'Enough')).toBe(true)
    expect(sameTitle('Square (2017)', 'Square')).toBe(true)
    expect(sameTitle('Fresh Air (Instrumental)', 'Fresh Air')).toBe(false)
    expect(sameTitle('Fresh Air - Live', 'Fresh Air')).toBe(false)
    expect(sameTitle('Air', 'Air Force')).toBe(false)
    expect(sameTitle('Fresh', null)).toBe(false)
  })

  test('넘김: 30초~절반만 듣고 넘긴 곡은 내리고, 넘긴 전이는 flow로 치지 않는다. 다른 사람이 넘긴 건 상관없다', async () => {
    const [seed, passed, kept, exit] = await ensureTracks([7411, 7412, 7413, 7414])
    const me = await freshUser('skips')
    // 시드 다음에 passed·kept를 똑같이 두 번씩 끝까지 들었다
    for (let i = 0; i < 2; i++) {
      await play(me.id, seed!, { at: ago(5 + i) })
      await play(me.id, passed!, { prev: seed, at: minutes(ago(5 + i), 4) })
      await play(me.id, seed!, { at: ago(7 + i) })
      await play(me.id, kept!, { prev: seed, at: minutes(ago(7 + i), 4) })
    }
    // 요즘 passed는 두 번 넘겼다 · exit는 시드 다음에 나올 때마다 넘겼다
    await play(me.id, passed!, { skip: true, at: ago(1) })
    await play(me.id, passed!, { skip: true, at: ago(1.5) })
    for (let i = 0; i < 3; i++) {
      await play(me.id, seed!, { at: ago(10 + i) })
      await play(me.id, exit!, { prev: seed, skip: true, at: minutes(ago(10 + i), 4) })
    }
    // 다른 사람은 kept를 계속 넘긴다
    const other = await freshUser('skips-other')
    for (let i = 0; i < 4; i++) await play(other.id, kept!, { skip: true, at: ago(1 + i) })

    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(keys(recs).indexOf(7413)).toBeGreaterThanOrEqual(0)
    expect(keys(recs).indexOf(7413)).toBeLessThan(keys(recs).indexOf(7412) < 0 ? 99 : keys(recs).indexOf(7412))
    expect(recs.find((r) => r.itunesId === 7414)?.reason).not.toBe('flow')
    // 끄면 넘긴 전이도 이어 들은 걸로 센다
    const off = await withTuning({ skips: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(off.find((r) => r.itunesId === 7414)?.reason).toBe('flow')
  })

  test('취향: 비슷한 아티스트 중 내가 많이 들은 아티스트가 앞으로 (목록 순서보다). 다른 사람 취향은 안 쓴다', async () => {
    const [seed, b1, b2] = await ensureTracks([7421, 7441, 7442])
    await db.insert(sources).values({ trackId: seed!, videoId: fakeVideoId(7421), title: 't', artists: 'a', score: 90 }).onConflictDoNothing()
    const me = await freshUser('profile')
    // YouTube Music은 First Listed를 먼저 비슷하다고 하지만, 나는 Second Listed를 즐겨 듣는다
    for (let i = 0; i < 3; i++) {
      await play(me.id, b1!, { at: ago(3 + i) })
      await play(me.id, b2!, { at: ago(3.5 + i) })
    }
    const [a1, a2] = await ensureTracks([7431, 7432])
    const other = await freshUser('profile-other')
    for (let i = 0; i < 8; i++) await play(other.id, i % 2 ? a1! : a2!, { at: ago(1 + i) })

    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(firstOf(recs, 'Second Listed')).toBeLessThan(firstOf(recs, 'First Listed'))
    // 취향(과 즐겨 듣는 곡 후보)을 끄면 목록 순서대로
    const off = await withTuning({ profile: false, familiar: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(firstOf(off, 'First Listed')).toBeLessThan(firstOf(off, 'Second Listed'))
  })

  test('즐겨 듣는 곡: 시드와 장르가 같은 내 단골곡이 similar로 섞인다. 다른 사람 단골곡은 아니다', async () => {
    const [seed, warm, cold] = await ensureTracks([7451, 7471, 7472])
    await db.insert(sources).values({ trackId: seed!, videoId: fakeVideoId(7451), title: 't', artists: 'a', score: 90 }).onConflictDoNothing()
    const me = await freshUser('familiar')
    for (let i = 0; i < 4; i++) await play(me.id, warm!, { at: ago(2 + i) })
    await db.insert(likes).values({ userId: me.id, trackId: warm! })
    const other = await freshUser('familiar-other')
    for (let i = 0; i < 10; i++) await play(other.id, cold!, { at: ago(1 + i) })
    await db.insert(likes).values({ userId: other.id, trackId: cold! })

    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(recs.find((r) => r.itunesId === 7471)?.reason).toBe('similar')
    expect(keys(recs)).not.toContain(7472)
    // 비슷한 아티스트(Far Hills)도 그대로
    expect(recs.some((r) => r.artist === 'Far Hills' && r.reason === 'similar')).toBe(true)
    const off = await withTuning({ familiar: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(keys(off)).not.toContain(7471)
  })

  test('비율: 들어 본 곡이 아무리 점수가 높아도 앞쪽 3곡 중 하나는 처음 듣는 곡', async () => {
    const [seed, d5, d6, t7, t8] = await ensureTracks([7481, 7485, 7486, 7487, 7488])
    const me = await freshUser('mix')
    // 시드 다음에 들은 곡 넷 (40일 전: 요즘 새 곡 비율을 모르니 기본 60%)
    for (const [i, t] of [d5, d6, t7, t8].entries()) {
      await play(me.id, seed!, { at: ago(40 + i) })
      await play(me.id, t!, { prev: seed, at: minutes(ago(40 + i), 4) })
    }
    const familiarIds = new Set([7485, 7486, 7487, 7488])
    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(recs.slice(0, 3).filter((r) => !familiarIds.has(r.itunesId)).length).toBeGreaterThanOrEqual(1)
    // 새 곡은 시드 아티스트의 안 들은 곡 (Blend Track)
    expect(recs.slice(0, 3).some((r) => r.artist === 'Mix Seed')).toBe(true)
    const off = await withTuning({ mix: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(off.slice(0, 3).every((r) => familiarIds.has(r.itunesId))).toBe(true)
  })

  test('비율: 끼울 만한 새 곡(차트로 채운 곡·다른 장르·넘긴 곡이 아닌)이 없으면 억지로 끼우지 않는다', async () => {
    // 곡이 하나뿐인 시드 아티스트, 비슷한 아티스트도 모름 → 새 곡 후보는 차트(다른 장르)뿐
    const [seed, d5, d6, t7, t8] = await ensureTracks([7511, 7485, 7486, 7487, 7488])
    const me = await freshUser('mix-filler')
    for (const [i, t] of [d5, d6, t7, t8].entries()) {
      await play(me.id, seed!, { at: ago(40 + i) })
      await play(me.id, t!, { prev: seed, at: minutes(ago(40 + i), 4) })
    }
    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(recs.slice(0, 3).map((r) => r.itunesId).every((k) => [7485, 7486, 7487, 7488].includes(k))).toBe(true)
    expect(recs.slice(0, 3).some((r) => r.reason === 'chart')).toBe(false)
  })

  test('다양성: 큐 끝에 한 아티스트가 몰려 있으면 그 아티스트는 덜 (자동 재생이 한 아티스트로만 흘러가지 않게)', async () => {
    const [seed, heavy2, heavy3, heavy4, side] = await ensureTracks([7501, 7502, 7503, 7504, 7505])
    const me = await freshUser('diversity')
    // 시드 다음에 Tail Heavy 곡은 두 번, Other Path 곡은 한 번 이어 들었다 → 보통은 Tail Heavy가 위
    for (let i = 0; i < 2; i++) {
      await play(me.id, seed!, { at: ago(3 + i) })
      await play(me.id, heavy2!, { prev: seed, at: minutes(ago(3 + i), 4) })
    }
    await play(me.id, seed!, { at: ago(5) })
    await play(me.id, side!, { prev: seed, at: minutes(ago(5), 4) })
    const at = (recs: { itunesId: number }[], k: number) => keys(recs).indexOf(k)

    const plain = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(at(plain, 7502)).toBeLessThan(at(plain, 7505))
    // 큐 끝 10곡 중 7곡이 Tail Heavy
    const queue = [heavy3!, heavy4!, heavy3!, heavy4!, seed!, heavy3!, heavy4!, heavy3!, heavy4!, heavy3!]
    const tail = await recommend(me, { seeds: [seed!], exclude: queue, recent: queue, limit: 10 })
    expect(at(tail, 7505)).toBeLessThan(at(tail, 7502))
    const off = await withTuning({ diversity: false }, () => recommend(me, { seeds: [seed!], exclude: queue, recent: queue, limit: 10 }))
    expect(at(off, 7502)).toBeLessThan(at(off, 7505))
    // 다른 사람이 큐에 뭘 넣든 내 추천과는 상관없다 (recent는 내 큐만 받는다): 다른 사람 기록도 마찬가지
    const other = await freshUser('diversity-other')
    for (let i = 0; i < 5; i++) await play(other.id, side!, { prev: seed, at: ago(1 + i) })
    const again = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(keys(again)).toEqual(keys(plain))
  })

  test('새 발매: 90일 안에 나온 곡이 조금 위로', async () => {
    const [seed] = await ensureTracks([7491])
    const me = await freshUser('fresh')
    const recs = await recommend(me, { seeds: [seed!], limit: 10 })
    expect(keys(recs).indexOf(7493)).toBeLessThan(keys(recs).indexOf(7492))
    const off = await withTuning({ fresh: false }, () => recommend(me, { seeds: [seed!], limit: 10 }))
    expect(keys(off).indexOf(7492)).toBeLessThan(keys(off).indexOf(7493))
  })
})

describe('자동 재생 (autofill)', () => {
  test('남은 곡이 3곡 미만일 때만, 큐에 없는 곡으로 3개 붙인다', async () => {
    const me = await freshUser('auto')
    let s = await addToQueue(me, [1001, 1002], 'replace')
    const r1 = await autofill(me)
    expect(r1.added).toBe(3)
    expect(r1.state.items).toHaveLength(5)
    const ids = r1.state.items.map((i) => i.itunesId)
    expect(new Set(ids).size).toBe(5)

    // 이제 남은 곡 4개 → 더 안 붙인다 (곡 경계마다 불러도 안전)
    expect((await autofill(me)).added).toBe(0)

    // 끝 근처로 가면 다시 붙인다
    s = r1.state
    await setCursor(me, { version: s.version, index: 3, positionSec: 0 })
    expect((await autofill(me)).added).toBe(3)

    // 반복 중엔 큐가 처음으로 돌아가니 안 붙인다
    const loop = await updateUser(me, { settings: { repeat: 'all' } })
    await addToQueue(loop, [3001], 'replace')
    expect((await autofill(loop)).added).toBe(0)

    // 자동 재생 끄면(큐만 재생) 안 붙인다
    const off = await updateUser(loop, { settings: { autoplay: false, repeat: 'off' } })
    await addToQueue(off, [3001], 'replace')
    expect((await autofill(off)).added).toBe(0)
  })

  test('30초도 안 돼 넘긴 곡(기록엔 안 남는다)은 다시 추천하지 않는다', async () => {
    const me = await freshUser('auto-quick-skip')
    let s = await addToQueue(me, [1001, 1002], 'replace')
    s = (await autofill(me)).state
    const auto = s.items.slice(2).map((i) => i.trackId!)
    expect(auto).toHaveLength(3)
    // 붙은 곡으로 가서 바로 다음으로 (30초 안): 그 곡은 빨리 넘긴 곡
    await setCursor(me, { version: s.version, index: 2, positionSec: 0 })
    await setCursor(me, { version: s.version, index: 3, positionSec: 0 })
    // 다른 큐에서 같은 시드로 추천하면 빨리 넘긴 곡은 빠진다 (나머지 붙었던 곡은 나올 수 있다)
    await addToQueue(me, [1001, 1002], 'replace')
    const recs = await recommend(me, { seeds: [s.items[1]!.trackId!, s.items[0]!.trackId!], limit: 30 })
    expect(recs.some((r) => r.trackId === auto[0])).toBe(false)
  })

  test('동시에 두 번 불러도 한 번만 붙인다 (기기 둘이 같이 묻거나, 큐 끝과 곡 경계 요청이 겹칠 때)', async () => {
    const me = await freshUser('auto-race')
    await addToQueue(me, [1001, 1002], 'replace')
    const [a, b] = await Promise.all([autofill(me), autofill(me)])
    const items = (await stateFor(me)).items
    expect(items).toHaveLength(5)
    expect(new Set(items.map((i) => i.itunesId)).size).toBe(5)
    // 늦게 온 쪽도 붙은 뒤의 큐를 받는다
    expect(a.state.items).toHaveLength(5)
    expect(b.state.items).toHaveLength(5)
  })

  test('같은 큐로 다시 부르면 방금 붙였던 곡은 덜 붙인다 (날마다 같은 곡만 붙지 않게)', async () => {
    const me = await freshUser('auto-again')
    await addToQueue(me, [1001, 1002], 'replace')
    const first = (await autofill(me)).state.items.slice(2).map((i) => i.itunesId)
    expect(first).toHaveLength(3)
    await addToQueue(me, [1001, 1002], 'replace')
    const second = (await autofill(me)).state.items.slice(2).map((i) => i.itunesId)
    expect(second).toHaveLength(3)
    expect(second.some((k) => !first.includes(k))).toBe(true)
  })

  test('반복 설정이 생기기 전에 저장된 사용자도 자동 재생은 그대로 (빠진 설정 키는 기본값)', async () => {
    const made = await freshUser('legacy')
    await db.update(users).set({ settings: { autoplay: true, chartCountry: 'kr' } as UserSettings }).where(eq(users.id, made.id))
    invalidateUser(made)
    const me = (await userById(made.id))!
    expect(me.settings.repeat).toBe('off')
    await addToQueue(me, [1001, 1002], 'replace')
    expect((await autofill(me)).added).toBe(3)
  })
})

describe('아티스트 · 앨범 화면 (iTunes lookup)', () => {
  test('아티스트: 한글 표기, 그 아티스트의 곡과 앨범(최신순), 앨범: 트랙 순서대로', async () => {
    const { artistPage, albumPage, trackLinks } = await import('../../src/sources/itunes.ts')
    const a = await artistPage(1)
    expect(a.name).toBe('아이유')
    // 같은 곡의 다른 발매본(Celebrity 싱글)은 하나만
    expect(a.songs.map((s) => s.itunesId)).toEqual([1001, 1002, 1003, 1004])
    expect(a.albums.map((x) => x.title).sort()).toEqual(['Celebrity - Single', 'Eight', 'LILAC', 'Love poem'])

    const links = await trackLinks(1002)
    expect(links).toEqual({ artistId: 1, collectionId: fakeAlbumId('LILAC') })
    const al = await albumPage(links.collectionId!)
    expect(al!.album).toMatchObject({ title: 'LILAC', artist: '아이유', trackCount: 2 })
    expect(al!.songs.map((s) => [s.itunesId, s.title])).toEqual([
      [1001, '라일락'],
      [1002, 'Celebrity'],
    ])
    expect(await albumPage(799_999)).toBeNull()
  })
})
