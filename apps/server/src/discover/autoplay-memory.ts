/**
 * 자동 재생의 기억 (DB: 서버를 다시 켜도 남는다).
 * - 자동 재생이 붙인 곡 (autoplay_adds): 며칠 다시 안 붙이기 · 그 곡을 들은 재생은 출처를 표시 (plays.viaAutoplay)
 * - 30초도 안 듣고 넘긴 곡 (quick_skips): 클라이언트는 이런 재생을 기록으로 보내지 않아 추천엔 '안 들은 곡'으로 보이고,
 *   자동 재생이 방금 넘긴 곡을 새 곡이라며 다시 붙였다 (2026-12). 자동 재생이 붙인 곡을 넘긴 건 거절(며칠),
 *   내가 넣은 곡을 넘긴 건 '지금은 아님'(자동 재생에서만 하루)
 */
import { and, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { autoplayAdds, quickSkips } from '../db/schema.ts'

const DAY = 86_400_000
/** 자동 재생이 붙인 곡을 다시 덜 붙이는 기간 · 붙인 곡을 들은 재생을 자동 재생에서 온 것으로 칠 기간 */
export const AUTO_AVOID_DAYS = 3
const AUTO_ORIGIN_MS = 12 * 60 * 60_000
/** 자동 재생이 붙인 곡을 빨리 넘김(거절): 추천에서 빼는 기간 · 내가 넣은 곡을 빨리 넘김: 자동 재생에서만 빼는 기간 */
const REJECT_DAYS = 7
const NOT_NOW_DAYS = 1
const KEEP_DAYS = 30

/** 사용자마다 가끔 오래된 기록을 지운다 (프로세스마다 하루 한 번) */
const prunedAt = new Map<number, number>()
async function prune(userId: number) {
  const last = prunedAt.get(userId) ?? 0
  if (Date.now() - last < DAY) return
  prunedAt.set(userId, Date.now())
  const cutoff = new Date(Date.now() - KEEP_DAYS * DAY)
  await db.delete(autoplayAdds).where(and(eq(autoplayAdds.userId, userId), lt(autoplayAdds.addedAt, cutoff)))
  await db.delete(quickSkips).where(and(eq(quickSkips.userId, userId), lt(quickSkips.skippedAt, cutoff)))
}

export async function recordAutoAdded(userId: number, trackIds: number[]) {
  if (!trackIds.length) return
  await db.insert(autoplayAdds).values(trackIds.map((trackId) => ({ userId, trackId })))
  await prune(userId)
}

/** 최근 자동 재생이 붙인 곡 (trackId) */
export async function recentAutoAdded(userId: number, days = AUTO_AVOID_DAYS): Promise<number[]> {
  const rows = await db
    .selectDistinct({ trackId: autoplayAdds.trackId })
    .from(autoplayAdds)
    .where(and(eq(autoplayAdds.userId, userId), gt(autoplayAdds.addedAt, new Date(Date.now() - days * DAY))))
  return rows.map((r) => r.trackId)
}

/** 최근(2시간) 자동 재생이 붙인 곡, 최근 것부터 n곡 (큐를 새로 시작해도 한 아티스트만 이어지지 않게) */
export async function lastAutoAdded(userId: number, n = 9): Promise<number[]> {
  const rows = await db
    .select({ trackId: autoplayAdds.trackId })
    .from(autoplayAdds)
    .where(and(eq(autoplayAdds.userId, userId), gt(autoplayAdds.addedAt, new Date(Date.now() - 2 * 60 * 60_000))))
    .orderBy(desc(autoplayAdds.id))
    .limit(n)
  return rows.map((r) => r.trackId)
}

/** 이 곡은 그때(at) 전 12시간 안에 자동 재생이 붙인 곡이었나 */
export async function wasAutoAdded(userId: number, trackId: number, at = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ id: autoplayAdds.id })
    .from(autoplayAdds)
    .where(
      and(
        eq(autoplayAdds.userId, userId),
        eq(autoplayAdds.trackId, trackId),
        gt(autoplayAdds.addedAt, new Date(at.getTime() - AUTO_ORIGIN_MS)),
        lt(autoplayAdds.addedAt, new Date(at.getTime() + 60_000)),
      ),
    )
    .limit(1)
  return !!row
}

export async function recordQuickSkip(userId: number, trackId: number) {
  const auto = await wasAutoAdded(userId, trackId)
  await db.insert(quickSkips).values({ userId, trackId, auto })
  await prune(userId)
}

/** 추천에서 뺄 빨리 넘긴 곡: 자동 재생이 붙였다 넘긴 곡(며칠), 자동 재생이면 내가 넣었다 넘긴 곡도(하루) */
export async function quickSkipped(userId: number, opts: { autoplay: boolean }): Promise<number[]> {
  const rows = await db.execute<{ track_id: number }>(sql`
    select distinct track_id from quick_skips
    where user_id = ${userId} and (
      (auto and skipped_at > now() - make_interval(days => ${REJECT_DAYS}))
      ${opts.autoplay ? sql`or skipped_at > now() - make_interval(days => ${NOT_NOW_DAYS})` : sql``}
    )`)
  return [...rows].map((r) => r.track_id)
}

/** 이 곡들 중 최근(하루) 빨리 넘긴 곡 (자동 재생 시드에서 뺀다) */
export async function skippedAmong(userId: number, trackIds: number[]): Promise<Set<number>> {
  if (!trackIds.length) return new Set()
  const rows = await db
    .selectDistinct({ trackId: quickSkips.trackId })
    .from(quickSkips)
    .where(and(eq(quickSkips.userId, userId), inArray(quickSkips.trackId, trackIds), gt(quickSkips.skippedAt, new Date(Date.now() - DAY))))
  return new Set(rows.map((r) => r.trackId))
}
