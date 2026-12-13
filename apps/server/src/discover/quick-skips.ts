/**
 * 빨리 넘긴 곡 (30초도 안 듣고 넘김): 재생 기록엔 남지 않는다(library.ts MIN_LISTEN_SEC). 그러면 추천엔 '안 들은 곡'으로 보여서,
 * 자동 재생이 방금 넘긴 곡을 새 곡이라며 다시 붙인다 → 며칠은 추천하지 않는다 (메모리: 서버를 다시 켜면 잊는다)
 */
const QUICK_SKIP_MS = 3 * 86_400_000
const MAX_PER_USER = 500
const skipped = new Map<number, Map<number, number>>()

export function rememberQuickSkip(userId: number, trackId: number) {
  const m = skipped.get(userId) ?? new Map<number, number>()
  m.delete(trackId)
  m.set(trackId, Date.now())
  while (m.size > MAX_PER_USER) m.delete(m.keys().next().value!)
  skipped.set(userId, m)
}

/** 최근에 빨리 넘긴 곡 (trackId) */
export function recentQuickSkips(userId: number): number[] {
  const m = skipped.get(userId)
  if (!m) return []
  for (const [id, at] of m) if (Date.now() - at > QUICK_SKIP_MS) m.delete(id)
  return [...m.keys()]
}
