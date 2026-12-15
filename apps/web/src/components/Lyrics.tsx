import { createComputed, createEffect, createMemo, For, on, onCleanup, onMount, Show } from 'solid-js'
import { api, unwrap } from '../lib/api.ts'
import { DUR, play, scrollGlide, turnIn, turnOut } from '../lib/motion.ts'
import { createQ, queryClient } from '../lib/query.ts'
import { turn } from '../lib/turn.ts'
import { activeLine, parseLrc } from '../player/lyrics.ts'
import { addLyricSource, scrubTarget } from '../player/scrub.ts'
import { engine, player } from '../player/store.ts'
import { tr } from '../lib/i18n.ts'

/** 어느 곡의 가사인지 같이 들고 있는다: 곡이 막 바뀐 순간엔 아직 앞 곡의 가사가 남아 있다 */
const lyricsQuery = (trackId: number | undefined) => ({
  queryKey: ['lyrics', trackId],
  queryFn: async () => ({ ...(await unwrap(api.tracks({ trackId: trackId! }).lyrics.get())), of: trackId! }),
  enabled: trackId !== undefined,
  staleTime: 60 * 60_000,
  retry: 1,
})

/** 다음 곡 가사를 미리: 곡이 넘어갈 때 '불러오는 중'이 번쩍이지 않게 */
export function warmLyrics(trackId: number | undefined) {
  if (trackId !== undefined) void queryClient.prefetchQuery(lyricsQuery(trackId))
}

/** 곡이 넘어갈 때 가사가 옆으로 움직이는 모양 */
const LYRICS_TURN = { dist: 56, text: true }
/** 새 가사가 이보다 늦으면 '불러오는 중'을 보여 준다 */
const LYRICS_WAIT = 600

/**
 * 싱크 가사면 지금 줄을 따라가고, 줄을 누르면 그 위치로. 일반 가사면 그냥 보여준다.
 * 재생 위치 막대를 끄는 동안엔 놓을 자리의 줄을 따라가고(강조색), 막대는 보이는 가사의 줄 시작에 붙는다 (player/scrub.ts).
 */
export function Lyrics(p: { class?: string; big?: boolean }) {
  const trackId = () => player.item?.trackId
  const q = createQ(() => lyricsQuery(trackId()))
  const data = () => (q.data?.of === trackId() ? q.data : undefined)
  const loading = createMemo(() => !data() && !q.isError)
  const lines = createMemo(() => {
    const synced = data()?.synced
    return synced ? parseLrc(synced) : []
  })
  const current = createMemo(() => activeLine(lines(), scrubTarget() ?? player.position))
  const scrubbing = () => scrubTarget() !== null

  /*
   * 스크롤은 '지금 줄'에서 매번 계산한다. 이전 곡·이전 화면의 스크롤 위치를 들고 있지 않는다.
   * - 처음 보일 때(가사 열기, 화면 크기 변경으로 다시 보임), 가사가 새로 그려질 때 → 애니메이션 없이 바로 지금 줄
   * - 줄이 바뀔 때 → 부드럽게 따라감
   * - 사용자가 스크롤하면 그동안은 안 따라가고, 손을 뗀 지 4초 뒤 지금 줄로 돌아감
   * - 곡이 바뀌면 사용자 스크롤 상태도 버린다
   */
  let box: HTMLDivElement | undefined
  let userScrolling = false
  let resumeTimer: ReturnType<typeof setTimeout> | undefined

  const scrollToCurrent = (smooth: boolean) => {
    // 일반(싱크 없는) 가사는 따라갈 줄이 없다 → 사용자가 둔 위치 그대로 (곡이 바뀔 때만 맨 위로)
    if (!box || userScrolling || box.clientHeight === 0 || lines().length === 0) return
    const i = current()
    const el = i >= 0 ? box.querySelector<HTMLElement>(`[data-line="${i}"]`) : null
    const top = el ? el.offsetTop - box.clientHeight * 0.38 : 0
    void scrollGlide(box, { top }, smooth ? DUR.scroll : 0)
  }

  // 곡이 넘어가면 앞 곡 가사는 밀려 나가고, 새 가사는 다 왔을 때 반대쪽에서 들어온다. 그사이 빈자리는 투명하게 둔다
  let entering: ReturnType<typeof setTimeout> | undefined
  const enter = () => {
    clearTimeout(entering)
    entering = undefined
    if (box && !turnIn(box, turn().dir, LYRICS_TURN)) box.style.opacity = ''
  }
  createComputed(
    on(
      trackId,
      () => {
        clearTimeout(entering)
        entering = undefined
        if (!box || !turnOut(box, turn().dir, LYRICS_TURN)) return
        box.style.opacity = '0'
        entering = setTimeout(enter, LYRICS_WAIT)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      [trackId, loading],
      ([, wait], prev) => {
        if (wait) return
        if (entering) enter()
        else if (prev?.[1]) play(box, { opacity: [0, 1] }) // '불러오는 중' 자리에 늦게 온 가사
      },
      { defer: true },
    ),
  )
  onCleanup(() => clearTimeout(entering))

  const onUserScroll = () => {
    userScrolling = true
    clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => {
      userScrolling = false
      scrollToCurrent(true)
    }, 4000)
  }

  // 곡이 바뀜: 이전 곡에서 한 스크롤은 의미 없음. 가사가 오기 전엔 맨 위
  createEffect(
    on(
      trackId,
      () => {
        userScrolling = false
        clearTimeout(resumeTimer)
        if (box) void scrollGlide(box, { top: 0 }, 0)
      },
      { defer: true },
    ),
  )
  // 가사가 (새로) 그려짐 → 바로 지금 줄
  createEffect(on(lines, () => scrollToCurrent(false)))
  // 줄이 바뀜 → 부드럽게. 막대를 끄는 중엔 손을 바로 따라가게 즉시
  createEffect(on(current, () => scrollToCurrent(!scrubbing()), { defer: true }))
  // 막대를 잡으면 가사를 손으로 스크롤해 둔 상태는 버린다 (끄는 위치를 따라가야 하니까)
  createEffect(
    on(scrubbing, (active) => {
      if (!active) return
      userScrolling = false
      clearTimeout(resumeTimer)
      scrollToCurrent(false)
    }),
  )

  onMount(() => {
    onCleanup(addLyricSource({ el: () => box, times: () => lines().map((l) => l.time) }))
    // 숨어 있다가 보이게 됐거나(display:none → 보임) 크기가 바뀌면 다시 맞춘다
    const ro = new ResizeObserver(() => scrollToCurrent(false))
    ro.observe(box!)
    onCleanup(() => ro.disconnect())
  })
  onCleanup(() => clearTimeout(resumeTimer))

  return (
    <div
      ref={box}
      class={`thin-scrollbar relative overflow-y-auto ${p.class ?? ''}`}
      onWheel={onUserScroll}
      onTouchMove={onUserScroll}
      onKeyDown={(e) => ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key) && onUserScroll()}
      data-testid="lyrics"
    >
      <Show when={trackId() !== undefined} fallback={<Empty text={tr('play.nothing')} />}>
        <Show when={!loading()} fallback={<Empty text={tr('lyrics.loading')} />}>
          <Show
            when={lines().length > 0}
            fallback={
              <Show when={data()?.plain} fallback={<Empty text={data()?.instrumental ? tr('lyrics.instrumental') : tr('lyrics.none')} />}>
                <p class={`whitespace-pre-line py-6 leading-relaxed text-dim ${p.big ? 'text-xl font-semibold' : 'text-[15px]'}`}>{data()!.plain}</p>
              </Show>
            }
          >
            <div class={`flex flex-col py-[30vh] ${p.big ? 'gap-5' : 'gap-3'}`}>
              <For each={lines()}>
                {(l, i) => (
                  <button
                    data-line={i()}
                    aria-current={i() === current() ? 'true' : undefined}
                    class={`lyric-line text-left font-semibold ${p.big ? 'text-2xl leading-snug md:text-3xl' : 'text-lg leading-snug'} ${
                      i() === current() ? (scrubbing() ? 'text-accent' : 'text-fg') : i() < current() ? 'text-fg/35' : 'text-fg/45 hover:text-fg/70'
                    }`}
                    onClick={() => engine().seekTrack(l.time)}
                  >
                    {l.text || '♪'}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

const Empty = (p: { text: string }) => <div class="grid h-full min-h-40 place-items-center text-sm text-faint">{p.text}</div>
