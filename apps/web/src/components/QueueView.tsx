import ListMusic from 'lucide-solid/icons/list-music'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import Repeat from 'lucide-solid/icons/repeat'
import Repeat1 from 'lucide-solid/icons/repeat-1'
import Shuffle from 'lucide-solid/icons/shuffle'
import Sparkles from 'lucide-solid/icons/sparkles'
import X from 'lucide-solid/icons/x'
import { For, Show } from 'solid-js'
import { fmtTotal } from '../lib/format.ts'
import { flipList } from '../lib/motion.ts'
import { createPlaylist, me, setAutoplay, setRepeat } from '../lib/library.ts'
import { clearUpcoming, currentIndex, jumpTo, moveInQueue, playingLocal, queue, removeAt, retryTrack, setShuffle, shuffleOn } from '../lib/queue.ts'
import { TrackRow } from './TrackRow.tsx'
import { tr } from '../lib/i18n.ts'

/** 지금 곡 + 다음 곡들. 오른쪽 패널(데스크톱)과 큐 화면(모바일)에서 같이 쓴다 */
export function QueueView(p: { compact?: boolean }) {
  const cur = () => currentIndex()
  const items = () => queue()?.items ?? []
  // 큐 항목(store)을 그대로 넘긴다: 곡을 빼고 넣어도 행이 새로 만들어지지 않고 자리만 바뀌어 flipList가 미끄러지게 할 수 있다
  const upcoming = () => items().slice(cur() + 1)
  const played = () => items().slice(0, Math.max(0, cur()))
  const remainingSec = () => upcoming().reduce((s, it) => s + (it.durationMs ?? 0) / 1000, 0)

  const repeat = () => me()?.settings.repeat ?? 'off'
  const autoplay = () => me()?.settings.autoplay ?? true
  const chip = (on: boolean) =>
    `flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40 ${on ? 'bg-accent/15 text-accent' : 'bg-white/[0.06] text-dim hover:text-fg'}`

  /** i: 큐 안 위치 (행은 그대로인데 앞에서 곡이 빠지면 바뀐다) */
  const row = (it: ReturnType<typeof items>[number], i: () => number, dim = false, reorder?: (from: number, to: number) => Promise<unknown>) => (
    <TrackRow
      track={it}
      active={i() === cur()}
      dim={dim}
      quick={false}
      showStatus
      onReorder={reorder}
      onPlay={() => (it.status === 'failed' ? void retryTrack(it.trackId) : jumpTo(i()))}
      menu={[
        { label: tr('queue.remove'), icon: X, run: () => void removeAt(i()) },
        ...(it.status === 'failed' ? [{ label: tr('queue.refetch'), icon: RefreshCw, run: () => void retryTrack(it.trackId) }] : []),
      ]}
      trailing={
        <button
          class="hidden size-8 shrink-0 place-items-center rounded-full text-faint hover:bg-white/10 hover:text-fg group-hover:grid group-focus-within:grid pointer-coarse:grid"
          onClick={(e) => (e.stopPropagation(), void removeAt(i()))}
          aria-label={tr('queue.remove')}
        >
          <X class="size-4" />
        </button>
      }
    />
  )

  return (
    <div class="flex flex-col gap-5" data-testid="queue-view">
      <Show
        when={items().length > 0}
        fallback={
          <div class="flex flex-col items-center gap-3 py-16 text-center text-dim">
            <ListMusic class="size-10 text-faint" stroke-width={1.5} />
            <div>{tr('queue.empty')}</div>
            <div class="text-sm text-faint">{tr('queue.emptyHint')}</div>
          </div>
        }
      >
        <Show when={cur() >= 0}>
          <section>
            <h3 class="mb-1 px-2 text-xs font-semibold tracking-wide text-faint">{tr('nav.now')}</h3>
            {row(items()[cur()]!, cur)}
          </section>
        </Show>

        {/* 재생 방식: 셔플 · 반복 · 자동 재생(끄면 큐·플레이리스트만). 큐가 끝나면 어떻게 되는지 한 줄로 */}
        <section class="px-2">
          <div class="flex flex-wrap gap-2" role="group" aria-label={tr('queue.mode')}>
            <button class={chip(shuffleOn())} aria-pressed={shuffleOn()} onClick={() => void setShuffle(!shuffleOn())}>
              <Shuffle class="size-3.5" /> {tr('play.shuffle')}
            </button>
            <button class={chip(repeat() !== 'off')} aria-pressed={repeat() !== 'off'} onClick={() => void setRepeat(({ off: 'all', all: 'one', one: 'off' } as const)[repeat()])}>
              <Show when={repeat() === 'one'} fallback={<Repeat class="size-3.5" />}>
                <Repeat1 class="size-3.5" />
              </Show>
              {tr(`play.repeat.${repeat()}`)}
            </button>
            <button
              class={chip(autoplay() && repeat() === 'off')}
              aria-pressed={autoplay()}
              disabled={repeat() !== 'off'}
              onClick={() => void setAutoplay(!autoplay())}
              data-testid="autoplay-toggle"
            >
              <Sparkles class="size-3.5" /> {tr('queue.autoplay')}
            </button>
          </div>
          <p class="mt-2 text-xs text-faint" aria-live="polite">
            {playingLocal()
              ? tr('queue.hint.local')
              : repeat() === 'one'
              ? tr('queue.hint.one')
              : repeat() === 'all'
                ? tr('queue.hint.all')
                : autoplay()
                  ? tr('queue.hint.auto')
                  : tr('queue.hint.stop')}
          </p>
        </section>

        <section>
          <div class="mb-1 flex items-center justify-between px-2">
            <h3 class="text-xs font-semibold tracking-wide text-faint">
              {tr('queue.upNext')} <Show when={upcoming().length}>· {tr('count.songs', upcoming().length)} · {fmtTotal(remainingSec())}</Show>
            </h3>
            <Show when={upcoming().length}>
              <button class="text-xs text-dim hover:text-fg" onClick={() => void clearUpcoming()}>
                {tr('queue.clear')}
              </button>
            </Show>
          </div>
          {/* 다음 곡 목록 안 위치 → 큐 위치 */}
          <div class="flex flex-col" ref={flipList}>
            <For each={upcoming()}>{(it, k) => row(it, () => cur() + 1 + k(), false, (from, to) => moveInQueue(cur() + 1 + from, cur() + 1 + to))}</For>
          </div>
        </section>

        <Show when={!p.compact && played().length}>
          <section>
            <h3 class="mb-1 px-2 text-xs font-semibold tracking-wide text-faint">{tr('queue.played')}</h3>
            <For each={played()}>{(it, k) => row(it, k, true)}</For>
          </section>
        </Show>

        <button
          class="self-start rounded-full border border-line px-4 py-2 text-sm text-dim hover:border-fg/30 hover:text-fg"
          onClick={() => void createPlaylist({ fromQueue: true })}
        >
          {tr('queue.saveAsPlaylist')}
        </button>
      </Show>
    </div>
  )
}
