/**
 * 추천 재료를 들을 때 미리 모은다 (근본 원인, 2026-12: 자동 재생이 부를 때마다 iTunes로 후보를 찾았다).
 * 차가운 추천 한 번이 iTunes 12회 = 분당 20회 중 추천 몫(12회)을 혼자 다 써서, 곡을 몇 초마다 넘기면 다음 추천부터는 새 곡 재료가 하나도 없었다.
 * 그래서 재료 모으기를 '듣기'에 묶는다: 30초 넘게 들은 곡(커서가 30초 머묾 · 30초 넘게 들은 재생 기록)마다 그 곡을 시드로 한 추천을
 * 한가할 때 줄(WARM)로 한 번 돌려 재료(아티스트 곡 · 비슷한 아티스트 · 라디오 곡 검색)를 캐시 · DB에 채워 둔다 (결과는 버린다).
 * 넘긴 곡은 재료를 모으지 않으니 넘기기가 아무리 빨라도 요청은 늘지 않는다. 자동 재생은 모아 둔 것만 읽는다 (queue/autofill.ts)
 */
import { and, desc, gt, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { plays } from '../db/schema.ts'
import { deferJob } from '../sources/itunes.ts'
import { type User, userById } from '../users.ts'
import { recommend } from './recommend.ts'

const SEED_TTL_MS = 6 * 60 * 60_000
/** 최근에 재료를 다 모은 곡 (같은 곡을 또 듣거나 서버를 다시 켜도 캐시 · DB에 있으니 다시 돌려도 요청은 없다) */
const warmedAt = new Map<number, number>()
const WARM_AGAIN_MS = 6 * 60 * 60_000

/** 이 곡을 시드로 쓸 재료를 한가할 때 모은다 */
export function warmSeed(user: User, trackId: number) {
  const at = warmedAt.get(trackId)
  if (at && Date.now() - at < WARM_AGAIN_MS) return
  deferJob(
    `seed|${trackId}`,
    async () => {
      await recommend(user, { seeds: [trackId], limit: 6, itunes: 'warm', autoplay: true })
      warmedAt.set(trackId, Date.now())
      if (warmedAt.size > 5000) warmedAt.delete(warmedAt.keys().next().value!)
    },
    // 추천 한 번에 요청이 여럿 (아티스트 1 · 이름 몇 · 곡 검색 몇): 몫이 좀 있을 때 시작하고, 한도로 덜 끝나면 다시
    { ttlMs: SEED_TTL_MS, maxTries: 8, room: 4 },
  )
}

/** 서버를 다시 켜면 줄이 비므로: 최근 하루 들은 곡(최근 것부터 12곡)을 다시 줄에 (캐시 · DB에 있는 재료는 요청 없이 끝난다. 차가우면 곡마다 1~2분) */
export async function rewarmRecent() {
  try {
    const rows = await db
      .select({ userId: plays.userId, trackId: plays.trackId, at: sql<Date>`max(${plays.playedAt})` })
      .from(plays)
      .where(and(gt(plays.playedAt, new Date(Date.now() - 24 * 60 * 60_000))))
      .groupBy(plays.userId, plays.trackId)
      .orderBy(desc(sql`max(${plays.playedAt})`))
      .limit(12)
    const users = new Map<number, User | null>()
    // 오래된 것부터 줄에 넣어 최근 곡이 먼저 돈다
    for (const r of rows.reverse()) {
      if (!users.has(r.userId)) users.set(r.userId, await userById(r.userId))
      const u = users.get(r.userId)
      if (u) warmSeed(u, r.trackId)
    }
  } catch (e) {
    console.warn('[warm] rewarm failed:', e instanceof Error ? e.message : e)
  }
}
