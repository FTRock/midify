/**
 * (파일 이름: 차트 · 매칭 테스트가 첫 요청을 세므로 그 뒤에 돈다)
 * 빨리 넘기기 폭주 (2026-12 "들었던 것만 자꾸 추천"): 몇 초마다 다음 곡으로 넘기면 자동 재생이 계속 불려 iTunes 한도(분당 20회)가
 * 바닥나고, 새 곡 재료가 비어 들은 곡만 붙었다. 여기선 한도를 실제 비율 그대로(창 하나에 20회) 두고 창만 짧게 줄여 흉내 낸다.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { autoplayAdds, itunesCache, plays, quickSkips, sources, tracks } from '../../src/db/schema.ts'
import { recommend } from '../../src/discover/recommend.ts'
import { recordPlay } from '../../src/library/library.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { autofill, autoplaySeeds } from '../../src/queue/autofill.ts'
import { _setQuickSkipMs, addToQueue, setCursor, stateFor } from '../../src/queue/service.ts'
import { _resetItunesForTest, artistSongs, itunesStats, loadItunesCache, pendingWarm } from '../../src/sources/itunes.ts'
import { addSongs, DEEZER_ARTISTS, DEEZER_RADIO, fakeVideoId, itunesDown, netLog, RELATED, type Song } from './fake-net.ts'
import { freshUser } from './helpers.ts'

// 리듬 게임 장면: 아티스트 10명 × 6곡 (Electronic/Dance) · 다른 장면: K-Pop 4명 × 4곡
const RHYTHM = Array.from({ length: 10 }, (_, a) => ({ artistId: 170 + a, name: `Beat Crafter ${String.fromCharCode(65 + a)}` }))
const KPOP = Array.from({ length: 4 }, (_, a) => ({ artistId: 190 + a, name: `Idol Group ${a + 1}` }))
const rid = (a: number, k: number) => 7801 + a * 6 + k
const kid = (a: number, k: number) => 7901 + a * 4 + k
const songs: Song[] = [
  ...RHYTHM.flatMap((r, a) =>
    Array.from({ length: 6 }, (_, k) => ({
      id: rid(a, k),
      artistId: r.artistId,
      us: [`Storm Track ${a}-${k}`, r.name] as [string, string],
      album: `Storm Album ${a}`,
      genre: k % 2 ? 'Dance' : 'Electronic',
      ms: 180_000,
    })),
  ),
  ...KPOP.flatMap((r, a) =>
    Array.from({ length: 4 }, (_, k) => ({ id: kid(a, k), artistId: r.artistId, us: [`Idol Song ${a}-${k}`, r.name] as [string, string], album: `Idol Album ${a}`, genre: 'K-Pop', ms: 200_000 })),
  ),
]
const WINDOW = 1500
const SPAN = 20 // 창 하나에 20회 (운영과 같은 비율)

const ago = (h: number) => new Date(Date.now() - h * 3_600_000)
const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000)
/** 곡이 YouTube 영상과 매칭됨 (운영에선 들은 곡 · 큐에 들어간 곡은 받으면서 매칭된다: 비슷한 아티스트가 그 영상으로 찾는다) */
async function matched(ids: number[]) {
  const rows = await db.select({ id: tracks.id, itunesId: tracks.itunesId }).from(tracks).where(inArray(tracks.id, ids))
  for (const r of rows) {
    if (r.itunesId) await db.insert(sources).values({ trackId: r.id, videoId: fakeVideoId(r.itunesId), title: 't', artists: 'a', score: 90 }).onConflictDoNothing()
  }
}
async function play(userId: number, trackId: number, at: Date, prev?: number) {
  await db.insert(plays).values({ userId, trackId, prevTrackId: prev ?? null, listenedSec: 180, completed: true, playedAt: at })
}

beforeAll(() => {
  addSongs(songs)
  for (const [a, r] of RHYTHM.entries()) {
    // YouTube Music 비슷한 아티스트: 같은 장면의 다음 셋
    for (let k = 0; k < 6; k++) RELATED[fakeVideoId(rid(a, k))] = [1, 2, 3].map((d) => RHYTHM[(a + d) % 10]!.name)
    // Deezer 라디오: 같은 장면 다른 아티스트의 곡 (DB엔 없다 → iTunes 검색으로 잇는다)
    DEEZER_ARTISTS.push({ id: 900_200 + a, name: r.name, nb_fan: 2000 })
    DEEZER_RADIO[900_200 + a] = [4, 5, 6].flatMap((d) => [0, 3].map((k) => ({ title: `Storm Track ${(a + d) % 10}-${k}`, artist: RHYTHM[(a + d) % 10]!.name })))
  }
})

afterAll(() => {
  _resetItunesForTest({ perMinute: 100_000, warm: false })
  _setQuickSkipMs(30_000)
})

describe('자동 재생: 출처 · 빨리 넘김 기억 (DB)', () => {
  test('시드는 지금 곡과 그 앞에서 들은 곡 (자동 재생이 붙여 놓고 아직 안 들은 곡 · 빨리 넘긴 곡은 빼고)', () => {
    expect(autoplaySeeds([1, 2, 3, 4, 5, 6], 3, new Set())).toEqual([4, 3, 2])
    expect(autoplaySeeds([1, 2, 3, 4, 5, 6], 3, new Set([3]))).toEqual([4, 2, 1])
    // 다 넘겼으면 큐 끝 (넘기지 않은 곡)부터
    expect(autoplaySeeds([1, 2, 3, 4, 5, 6], 2, new Set([1, 2, 3]))).toEqual([6, 5, 4])
  })

  test('자동 재생이 붙인 곡을 들으면 출처가 남고, 붙인 곡을 넘긴 건 거절(홈에서도 뺀다) · 내가 넣은 곡을 넘긴 건 자동 재생에서만', async () => {
    const ids = await ensureTracks([rid(0, 0), rid(0, 1), rid(1, 0), rid(1, 1)])
    const me = await freshUser('origin')
    for (let d = 1; d <= 4; d++) {
      await play(me.id, ids[0]!, ago(24 * d))
      await play(me.id, ids[2]!, minutes(ago(24 * d), 4), ids[0])
    }
    const s = await addToQueue(me, [rid(0, 0), rid(1, 0)], 'replace')
    const r = await autofill(me)
    expect(r.added).toBe(3)
    const auto = r.state.items.slice(2).map((i) => i.trackId!)
    // 붙인 첫 곡은 끝까지 듣고, 내가 넣은 곡도 끝까지
    await recordPlay(me, { trackId: auto[0]!, listenedSec: 180, completed: true })
    await recordPlay(me, { trackId: s.items[1]!.trackId!, listenedSec: 180, completed: true })
    const mine = await db.select({ trackId: plays.trackId, via: plays.viaAutoplay }).from(plays).where(and(eq(plays.userId, me.id), inArray(plays.trackId, [auto[0]!, s.items[1]!.trackId!])))
    expect(mine.find((p) => p.trackId === auto[0])?.via).toBe(true)
    expect(mine.find((p) => p.trackId === s.items[1]!.trackId)?.via).toBe(false)
    // 붙인 둘째 곡 · 내가 넣은 곡(ids[1])을 빨리 넘김
    await recordPlay(me, { trackId: auto[1]!, listenedSec: 4, completed: false })
    await recordPlay(me, { trackId: ids[1]!, listenedSec: 4, completed: false })
    const qs = await db.select({ trackId: quickSkips.trackId, auto: quickSkips.auto }).from(quickSkips).where(eq(quickSkips.userId, me.id))
    expect(qs.find((q) => q.trackId === auto[1])?.auto).toBe(true)
    expect(qs.find((q) => q.trackId === ids[1])?.auto).toBe(false)
    // 서버를 다시 켠 것처럼 메모리를 비워도 (DB라) 그대로
    _resetItunesForTest({ perMinute: 100_000, warm: false })
    const home = await recommend(me, { seeds: [ids[0]!], limit: 40 })
    expect(home.some((x) => x.trackId === auto[1])).toBe(false)
    const auto2 = await recommend(me, { seeds: [ids[0]!], limit: 40, autoplay: true })
    expect(auto2.some((x) => x.trackId === auto[1] || x.trackId === ids[1])).toBe(false)
    expect((await db.select().from(autoplayAdds).where(eq(autoplayAdds.userId, me.id))).length).toBe(3)
  })
})

describe('iTunes 추천 재료: DB에 남기고, 못 받은 건 한가할 때', () => {
  test('요청 수: 차가운 추천 한 번은 아티스트 · 이름 · 곡 검색 하나씩에 한글 표기는 고른 곡에만 한 번, 모아 둔 것만 읽으면 0', async () => {
    const ids = await ensureTracks([rid(5, 0), rid(6, 0)])
    await matched(ids.map(Number))
    const me = await freshUser('cost')
    await db.delete(itunesCache)
    _resetItunesForTest({ perMinute: 100_000, warm: false })
    const kind = (l: string) => (l.includes('attribute=artistTerm') ? 'byName' : l.includes('/search') ? 'soft' : l.includes('entity=song') ? 'artist' : 'localize')
    const count = async (itunes: 'live' | 'cache') => {
      const before = netLog.length
      const recs = await recommend(me, { seeds: ids.map(Number).reverse(), limit: 6, familiarMax: 1 / 3, autoplay: true, itunes })
      const calls = netLog.slice(before).filter((l) => l.startsWith('itunes.apple.com'))
      const by: Record<string, number> = {}
      for (const l of calls) by[kind(l)] = (by[kind(l)] ?? 0) + 1
      return { recs, total: calls.length, by }
    }
    const cold = await count('live')
    console.log(`[cost] 차가운 추천 iTunes ${cold.total}회 ${JSON.stringify(cold.by)}`)
    expect(cold.recs.length).toBeGreaterThan(0)
    expect(cold.by.localize ?? 0).toBeLessThanOrEqual(1) // 예전: 재료마다 한 번씩 (이 장면에서 5회)
    expect(cold.total).toBeLessThanOrEqual(8) // 예전 12회 = 분당 추천 몫 전부
    // 같은 시드로 다시: 모아 둔 것만 읽으면 요청이 없다 (고른 곡 한글 표기도 이미 했다)
    const warm = await count('cache')
    expect(warm.total).toBe(0)
    expect(warm.recs.length).toBeGreaterThan(0)
  })

  test('한도가 차서 못 받은 아티스트 곡은 줄 세웠다가 받고, 다시 켜도(메모리 비움) DB에서 읽어 iTunes를 다시 묻지 않는다', async () => {
    _resetItunesForTest({ perMinute: 5, windowMs: 400, warm: true })
    // 사람 몫까지 다 씀 → 추천 재료(SPARE)는 못 받는다
    const { searchSongs } = await import('../../src/sources/itunes.ts')
    for (let i = 0; i < 5; i++) await searchSongs(`fill ${i} ${crypto.randomUUID()}`)
    await expect(artistSongs(RHYTHM[7]!.artistId, 15, { priority: 20, maxWaitMs: 0, reserveShare: 0.7, label: 'spare' })).rejects.toThrow()
    expect(pendingWarm()).toBeGreaterThan(0)
    // 창이 지나면 줄에서 받는다
    for (let i = 0; i < 40 && pendingWarm() > 0; i++) await Bun.sleep(50)
    expect(pendingWarm()).toBe(0)
    expect(itunesStats.ok.warm ?? 0).toBeGreaterThanOrEqual(1)
    const [row] = await db.select().from(itunesCache).where(eq(itunesCache.key, `artist|${RHYTHM[7]!.artistId}:15`))
    expect(row).toBeDefined()
    // 재시작 흉내: 메모리 비우고 iTunes를 막아도 DB에서
    _resetItunesForTest({ perMinute: 5, windowMs: 400, warm: false })
    itunesDown.on = true
    try {
      await loadItunesCache()
      const got = await artistSongs(RHYTHM[7]!.artistId, 15)
      expect(got.map((t) => t.itunesId)).toContain(rid(7, 0))
    } finally {
      itunesDown.on = false
    }
  })
})

describe('빨리 넘기기 폭주 (한도 그대로)', () => {
  test('26곡을 연달아 넘겨도(가끔 끝까지) 자동 재생은 매번 3곡: 같은 장면 · 셋 중 들은 곡 하나까지 · 넘긴 곡 다시 없음 · 한 아티스트 9곡에 둘까지, 재시작해도', async () => {
    // 차갑게 시작: 앞 테스트가 같은 장면 재료를 모아 두었다
    await db.delete(itunesCache)
    _resetItunesForTest({ perMinute: SPAN, windowMs: WINDOW, warm: true })
    _setQuickSkipMs(WINDOW / 2) // 운영의 30초 ≈ 창(1분)의 절반
    const me = await freshUser('storm')
    // 기록: 리듬 게임 아티스트 0~3의 곡 둘씩 + K-Pop을 더 자주 (취향은 K-Pop 쪽이 크다)
    const heardIds = await ensureTracks([0, 1, 2, 3].flatMap((a) => [rid(a, 0), rid(a, 1)]))
    const kpopIds = await ensureTracks(KPOP.flatMap((_, a) => [kid(a, 0), kid(a, 1), kid(a, 2)]))
    for (let d = 1; d <= 6; d++) {
      let prev: number | undefined
      for (const [i, id] of heardIds.entries()) {
        await play(me.id, id!, minutes(ago(24 * d), i * 4), prev)
        prev = id!
      }
      prev = undefined
      for (const [i, id] of kpopIds.entries()) {
        await play(me.id, id!, minutes(ago(24 * d + 6), i * 4), prev)
        prev = id!
      }
    }
    await matched([...heardIds, ...kpopIds].map(Number))
    const heard = new Set([...heardIds, ...kpopIds])
    const kpopTrack = new Set<number>()
    const genreOf = async (ids: number[]) => new Map((await db.select({ id: tracks.id, genre: tracks.genre, artist: tracks.artist }).from(tracks).where(inArray(tracks.id, ids))).map((r) => [r.id, r]))

    const skippedAt = new Map<number, number>() // 넘긴 곡 → 몇 번째 넘김
    const fills: { step: number; ids: number[]; asked: number }[] = []
    // 자동 재생이 직접 보낸 iTunes 요청 (한가할 때 모으기 WARM 빼고)
    const direct = () => Object.entries(itunesStats.ok).reduce((n, [k, v]) => n + (k === 'warm' ? 0 : v), 0)
    let state = await addToQueue(me, [rid(0, 0), rid(1, 0), rid(2, 0)], 'replace')
    let cursor = 0
    await setCursor(me, { version: state.version, index: 0, positionSec: 0 })
    const before = netLog.length
    let firstHalf = { ok: {} as Record<string, number>, limited: {} as Record<string, number> }
    for (let step = 0; step < 26; step++) {
      if (step === 13) {
        firstHalf = { ok: { ...itunesStats.ok }, limited: { ...itunesStats.limited } }
        // 재시작 흉내 (메모리 캐시 · 줄 · 커서 시각이 다 날아간다) + 처음 그 곡들로 큐를 다시 시작
        _resetItunesForTest({ perMinute: SPAN, windowMs: WINDOW, warm: true })
        state = await addToQueue(me, [rid(0, 0), rid(1, 0), rid(2, 0)], 'replace')
        cursor = 0
        await setCursor(me, { version: state.version, index: 0, positionSec: 0 })
      }
      const listen = step % 4 === 3
      const leaving = state.items[cursor]!.trackId!
      if (listen) {
        await Bun.sleep(WINDOW / 2 + 60)
        await recordPlay(me, { trackId: leaving, listenedSec: 180, completed: true })
      } else {
        await Bun.sleep(WINDOW / 10)
        skippedAt.set(leaving, step)
      }
      cursor++
      await setCursor(me, { version: state.version, index: cursor, positionSec: 0 })
      const remaining = state.items.length - 1 - cursor
      const asked0 = direct()
      const r = await autofill(me)
      if (remaining < 3) {
        expect(r.added).toBe(3)
        fills.push({ step, ids: r.state.items.slice(state.items.length).map((i) => i.trackId!), asked: direct() - asked0 })
        await matched(fills.at(-1)!.ids)
      } else expect(r.added).toBe(0)
      state = r.state
    }
    const all = fills.flatMap((f) => f.ids)
    const meta = await genreOf(all)
    console.log('[storm] ' + fills.map((f) => `${f.step}(${f.asked}): ` + f.ids.map((id) => `${meta.get(id)?.artist.slice(-1)}${heard.has(id) ? '*' : ''}`).join(',')).join(' | '))
    for (const id of all) if (meta.get(id)?.genre === 'K-Pop') kpopTrack.add(id)
    // 같은 장면 (리듬 게임 곡 뒤에 K-Pop 없음)
    expect([...kpopTrack]).toEqual([])
    // 셋 중 들은 곡은 하나까지
    for (const f of fills) expect(f.ids.filter((id) => heard.has(id)).length).toBeLessThanOrEqual(1)
    // 넘긴 곡이 그 뒤에 다시 붙지 않는다 (큐를 새로 시작하고, 서버를 다시 켠 뒤에도)
    for (const f of fills) for (const id of f.ids) expect((skippedAt.get(id) ?? Infinity) < f.step).toBe(false)
    // 한 아티스트는 연달아 붙은 9곡에 둘까지
    for (let i = 0; i + 9 <= all.length; i++) {
      const counts = new Map<string, number>()
      for (const id of all.slice(i, i + 9)) counts.set(meta.get(id)!.artist, (counts.get(meta.get(id)!.artist) ?? 0) + 1)
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(2)
    }
    // 새 곡 재료가 실제로 들어왔다: 라디오 곡 검색 · 비슷한 아티스트 검색이 iTunes에서 성공 (미뤄 둔 걸 한가할 때 받은 것 포함)
    const calls = netLog.slice(before).filter((l) => l.startsWith('itunes.apple.com/search'))
    expect(calls.filter((l) => l.includes('attribute=artistTerm')).length).toBeGreaterThan(0)
    expect(calls.filter((l) => !l.includes('attribute=artistTerm')).length).toBeGreaterThan(0)
    expect(all.filter((id) => !heard.has(id)).length).toBeGreaterThanOrEqual(Math.ceil(all.length * 0.6))
    // 재료는 들은 곡마다 한가할 때 모은다: 처음 몇 번 뒤로는 자동 재생이 직접 묻는 건 고른 곡 한글 표기 정도 (재시작 뒤 첫 번은 다시 모을 수 있다)
    const settled = fills.filter((f) => f.step >= 5 && f.step !== 13)
    console.log(`[storm] 자동 재생이 직접 보낸 iTunes 요청: ${fills.map((f) => f.asked).join(',')}`)
    expect(settled.reduce((n, f) => n + f.asked, 0) / settled.length).toBeLessThanOrEqual(2)
    // 받은 재료는 DB에 남아 있다
    const [cached] = [...(await db.execute<{ n: number }>(sql`select count(*)::int as n from itunes_cache`))]
    expect(cached!.n).toBeGreaterThan(0)
    console.log(`[storm] 재시작 전 itunes ok=${JSON.stringify(firstHalf.ok)} limited=${JSON.stringify(firstHalf.limited)}`)
    console.log(`[storm] fills=${fills.length} heard=${all.filter((id) => heard.has(id)).length}/${all.length} itunes ok=${JSON.stringify(itunesStats.ok)} limited=${JSON.stringify(itunesStats.limited)}`)
  }, 120_000)
})
