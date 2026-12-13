import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { likes, plays } from '../db/schema.ts'
import { lastAutoAdded, recentAutoAdded, recordAutoAdded, skippedAmong } from '../discover/autoplay-memory.ts'
import { recommend, type Recommendation } from '../discover/recommend.ts'
import { RateLimitedError } from '../sources/http.ts'
import { itunesStatsLine, pendingWarm } from '../sources/itunes.ts'
import type { User } from '../users.ts'
import { addToQueue, queueFor, stateFor, type QueueState } from './service.ts'

/** 남은 곡이 이보다 적으면 자동 재생이 추천곡을 붙인다 */
const LOW_WATER = 3

type AutofillResult = { added: number; state: QueueState }

/**
 * 한 사람의 자동 재생은 한 번에 하나: 큐를 읽고 판단하는 사이에 같은 요청이 또 오면(기기 둘, 큐 끝과 곡 경계가 겹침)
 * 둘 다 '남은 곡이 적다'고 보고 같은 추천을 두 번 붙였다 → 진행 중인 걸 같이 기다린다.
 * queue/service.ts의 serial로 감싸면 안에서 부르는 addToQueue(serial)가 제 차례를 기다리며 멈추고,
 * 추천을 고르는 동안(외부 요청) 그 사람의 커서·큐 변경까지 막힌다
 */
const inflight = new Map<number, Promise<AutofillResult>>()

/**
 * 자동 재생 시드: 지금 곡과 그 앞에서 들은 곡 (빨리 넘긴 곡은 뺀다). 예전엔 큐 끝 세 곡이었는데, 한 번 붙인 뒤엔 그게 자동 재생이
 * 붙여 놓고 아직 안 들은 곡이라 자동 재생이 제 추천을 시드로 또 추천했다 (작은 장면에서 Laur → Laur → Laur: 2026-12).
 * 앞에서 들은 곡이 하나도 없으면 지금 곡, 그것도 넘긴 곡이면 큐 끝에서
 */
export function autoplaySeeds(trackIds: number[], cursor: number, skipped: Set<number>): number[] {
  const out: number[] = []
  const c = Math.min(Math.max(cursor, 0), trackIds.length - 1)
  for (let i = c; i >= 0 && i >= c - 12 && out.length < 3; i--) {
    const id = trackIds[i]!
    if (!skipped.has(id) && !out.includes(id)) out.push(id)
  }
  if (out.length === 0) {
    for (let i = trackIds.length - 1; i >= 0 && out.length < 3; i--) if (!skipped.has(trackIds[i]!)) out.push(trackIds[i]!)
  }
  if (out.length === 0 && trackIds[c] !== undefined) out.push(trackIds[c]!)
  return out
}

/**
 * 자동 재생: 큐 끝에 가까워지면 마지막 곡들을 시드로 추천곡 3개를 이어 붙인다.
 * 클라이언트가 곡 경계마다 부르지만, 서버가 남은 곡 수·설정을 보고 판단하므로 여러 번 불러도 안전.
 */
export function autofill(user: User): Promise<AutofillResult> {
  const running = inflight.get(user.id)
  if (running) return running
  const run = autofillNow(user).finally(() => inflight.delete(user.id))
  inflight.set(user.id, run)
  return run
}

async function autofillNow(user: User): Promise<AutofillResult> {
  const q = await queueFor(user)
  const remaining = q.trackIds.length - 1 - q.cursorIndex
  if (q.trackIds.length === 0 || remaining >= LOW_WATER) return { added: 0, state: await stateFor(user) }
  // 큐 끝이 가까운데 안 붙인 이유를 남긴다 (곡이 안 넘어간다는 제보를 볼 때)
  const why = (added: number, note = '') =>
    console.log(
      `[autofill] user=${user.id} remaining=${remaining} autoplay=${user.settings.autoplay} repeat=${user.settings.repeat} added=${added}${note}` +
        ` itunes(ok/limited)=${itunesStatsLine()} pending=${pendingWarm()}`,
    )
  // 반복 중엔 큐가 처음으로 돌아가니 붙이지 않는다 (자동 재생을 끄면 '큐만 재생')
  if (!user.settings.autoplay || user.settings.repeat !== 'off') {
    why(0)
    return { added: 0, state: await stateFor(user) }
  }
  const skipped = await skippedAmong(user.id, q.trackIds.slice(Math.max(0, q.cursorIndex - 12)))
  // 큐 끝 곡들의 아티스트와 최근에 자동 재생이 붙였던 곡은 덜 (한 아티스트로만 흘러가거나 날마다 같은 곡만 붙지 않게)
  const ask = {
    seeds: autoplaySeeds(q.trackIds, q.cursorIndex, skipped),
    exclude: q.trackIds,
    recent: q.trackIds.slice(-10),
    avoidTracks: await recentAutoAdded(user.id),
    limit: 6,
    // 셋 중 들어 본 곡은 하나까지 (새 곡 후보가 있으면)
    familiarMax: 1 / 3,
    // 자동 재생이 최근 붙인 9곡과 붙일 곡을 합쳐 한 아티스트는 두 곡까지 (다른 후보가 있으면). 내가 고른 곡은 세지 않는다:
    // 한 아티스트를 이어 듣는 사람은 따라가고(평가: 큐 끝까지 세면 hit@10 14% → 9%), 자동 재생이 스스로 한 아티스트로 흘러가는 것만 막는다
    artistCap: 2,
    artistCapOver: await lastAutoAdded(user.id, 9),
    autoplay: true,
  }
  // 먼저 모아 둔 재료만으로 (iTunes 요청 0: 들은 곡마다 미리 모은다, discover/warm.ts). 새 곡이 둘도 안 나오면 그때만 몫 안에서 묻는다
  let recs = await recommend(user, { ...ask, itunes: 'cache' })
  let fresh = await newCount(user.id, recs.slice(0, LOW_WATER))
  let from = 'cache'
  if (fresh < 2) {
    from = 'live'
    recs = await recommend(user, { ...ask, itunes: 'live' })
    fresh = await newCount(user.id, recs.slice(0, LOW_WATER))
  }
  // 받기에 실패한 곡은 저절로 다시 받지 않는다: 붙이면 재생이 그 곡에서 멈춘다
  const usable = recs.filter((r) => r.status !== 'failed')
  const pick = usable.slice(0, LOW_WATER)
  if (pick.length === 0) {
    why(0, ` (추천 ${recs.length}곡 중 붙일 곡 없음)`)
    return { added: 0, state: await stateFor(user) }
  }
  let state: QueueState
  let added = pick
  try {
    state = await addToQueue(user, pick.map((r) => r.itunesId), 'append')
  } catch (e) {
    if (!(e instanceof RateLimitedError)) throw e
    // 처음 보는 곡은 iTunes에 물어봐야 붙일 수 있다: 검색 등으로 요청이 몰려 있으면 이미 아는 곡으로만 붙인다
    const known = usable.filter((r) => r.trackId !== null).slice(0, LOW_WATER)
    if (known.length === 0) {
      why(0, ' (iTunes 요청 몰림)')
      throw e // 429: 클라이언트가 조금 뒤 다시 묻는다
    }
    state = await addToQueue(user, known.map((r) => r.itunesId), 'append')
    added = known
  }
  // 못 찾은 곡은 addToQueue가 조용히 빼므로 실제로 늘어난 수를 센다
  const n = Math.max(0, state.items.length - q.trackIds.length)
  const appended = state.items.slice(q.trackIds.length).map((i) => i.trackId).filter((id): id is number => id !== null)
  await recordAutoAdded(user.id, appended)
  why(n, ` from=${from} new=${fresh}`)
  return { added: n, state }
}

/** 이 추천 중 내가 안 들은 곡 수 (DB에 없는 곡은 당연히 새 곡) */
async function newCount(userId: number, recs: Recommendation[]): Promise<number> {
  const ids = recs.map((r) => r.trackId).filter((id): id is number => id !== null)
  const heard = ids.length
    ? new Set((await db.selectDistinct({ id: plays.trackId }).from(plays).where(and(eq(plays.userId, userId), inArray(plays.trackId, ids)))).map((r) => r.id))
    : new Set<number>()
  return recs.filter((r) => r.trackId === null || !heard.has(r.trackId)).length
}

/** 홈 추천: 최근 들은 곡 + 좋아요를 시드로 */
export async function homeRecommendations(user: User, limit = 12): Promise<Recommendation[]> {
  const recent = await db
    .select({ trackId: plays.trackId })
    .from(plays)
    .where(eq(plays.userId, user.id))
    .orderBy(desc(plays.playedAt))
    .limit(20)
  const liked = await db
    .select({ trackId: likes.trackId })
    .from(likes)
    .where(eq(likes.userId, user.id))
    .orderBy(desc(likes.createdAt))
    .limit(3)
  const seeds = [...new Set([...recent.map((r) => r.trackId).slice(0, 5), ...liked.map((l) => l.trackId)])]
  // 홈: 최근 들은 곡·좋아요가 섞인 시드라 장르 관문은 시드 어느 하나와 가까우면 (자동 재생은 지금 흐름 기준)
  return recommend(user, { seeds, limit, genreFrom: 'all' })
}
