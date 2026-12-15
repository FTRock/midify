/**
 * 곡이 넘어가는 방향. 크게 보기의 아트 · 제목 · 가사가 이걸 보고 같은 쪽으로 움직인다:
 * 다음 곡이면 왼쪽으로 밀려 나가며 사라지고 새 곡이 오른쪽에서 들어온다, 이전 곡이면 거꾸로.
 * 버튼 · 키보드 · 잠금 화면 · 재생 목록에서 고르기 · 곡이 끝나 저절로 넘어가기를 따로 알릴 필요가 없게, 큐 안의 자리로 판단한다
 */
import { createMemo, createRoot } from 'solid-js'
import { player } from '../player/store.ts'
import { me } from './library.ts'
import { type Turn, turnOf } from './motion.ts'
import { currentIndex, queue } from './queue.ts'

/** 지금 곡과 그리로 온 방향. 곡이 바뀔 때만 바뀐다 */
export const turn = createRoot(() => {
  let id: number | undefined
  let at = -1
  let dir: Turn = 1
  return createMemo(
    () => {
      const next = player.item?.trackId
      const to = currentIndex()
      if (next !== id) {
        const items = queue()?.items ?? []
        // 그새 큐가 바뀌어 앞 곡의 자리가 밀렸을 수 있다
        const from = items[at]?.trackId === id ? at : items.findIndex((i) => i.trackId === id)
        dir = turnOf(from, to, items.length, me()?.settings.repeat === 'all')
        id = next
      }
      at = to
      return { id, dir }
    },
    undefined,
    { equals: (a, b) => a.id === b.id },
  )
})
