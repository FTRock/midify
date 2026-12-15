/** 단축키 도움말 (? 키). 목록은 lib/keys.ts의 SHORTCUTS 그대로 */
import X from 'lucide-solid/icons/x'
import { For } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Motion } from 'solid-motionone'
import { fx, Reveal } from '../lib/motion.ts'
import { helpOpen, setHelpOpen, SHORTCUTS } from '../lib/keys.ts'
import { useModal } from './Overlays.tsx'
import { tr } from '../lib/i18n.ts'

const GROUPS = ['play', 'go', 'view'] as const

export function ShortcutHelp() {
  return (
    <Portal>
      <Reveal when={helpOpen()} fx={fx.fade}>
        <div class="inset-app z-[85] grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => setHelpOpen(false)}>
          <Motion.section
            {...fx.rise}
            ref={(el) => useModal(el, () => setHelpOpen(false))}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcut-title"
            class="thin-scrollbar max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-panel p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="mb-5 flex items-center justify-between">
              <h2 id="shortcut-title" class="text-lg font-semibold">
                {tr('keys.title')}
              </h2>
              <button class="grid size-8 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => setHelpOpen(false)} aria-label={tr('common.close')}>
                <X class="size-4" />
              </button>
            </div>
            <div class="grid gap-x-10 gap-y-6 sm:grid-cols-2">
              <For each={GROUPS}>
                {(g) => (
                  <div class={g === 'go' ? 'sm:row-span-2' : ''}>
                    <h3 class="mb-2 text-xs font-semibold text-faint">{tr(`keys.group.${g}`)}</h3>
                    <dl class="flex flex-col">
                      <For each={SHORTCUTS.filter((s) => s.group === g)}>
                        {(s) => (
                          <div class="flex items-center justify-between gap-4 border-b border-line/60 py-2 text-sm last:border-0">
                            <dt class="text-dim">{tr(s.label)}</dt>
                            <dd class="flex shrink-0 gap-1">
                              <For each={s.keys}>
                                {(k) => <kbd class="min-w-7 rounded-md border border-line bg-raise px-1.5 py-0.5 text-center font-sans text-xs text-fg">{k}</kbd>}
                              </For>
                            </dd>
                          </div>
                        )}
                      </For>
                    </dl>
                  </div>
                )}
              </For>
            </div>
            <p class="mt-5 text-xs text-faint">{tr('keys.note')}</p>
          </Motion.section>
        </div>
      </Reveal>
    </Portal>
  )
}
