/** 화면 어디서나 부르는 가벼운 UI: 토스트, 이름 입력 창, 확인 창, 오른쪽 패널 */
import { createSignal } from 'solid-js'
import { createStore, produce } from 'solid-js/store'

// ---------------------------------------------------------------- 토스트

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error'
  action?: { label: string; run: () => void }
}

export const [toasts, setToasts] = createStore<Toast[]>([])
let seq = 0

export function toast(text: string, opts: { tone?: Toast['tone']; action?: Toast['action']; ms?: number } = {}) {
  const id = ++seq
  setToasts(produce((l) => void l.push({ id, text, tone: opts.tone ?? 'info', action: opts.action })))
  setTimeout(() => dismissToast(id), opts.ms ?? (opts.tone === 'error' ? 4500 : 2600))
  return id
}

export const dismissToast = (id: number) => setToasts((l) => l.filter((t) => t.id !== id))

// ---------------------------------------------------------------- 되돌리기

/** 마지막으로 되돌릴 수 있는 동작 (⌘Z / Ctrl+Z, 알림의 '되돌리기') */
let lastUndo: { run: () => Promise<unknown> | void; until: number; toast: number } | null = null
const UNDO_MS = 6000

/** 빼기·비우기처럼 되돌릴 수 있는 동작을 알린다. undo가 실패하면 던진다 (못 되돌렸다고 알린다) */
export function undoable(text: string, undo: () => Promise<unknown> | void) {
  if (lastUndo) dismissToast(lastUndo.toast)
  const entry = { run: undo, until: Date.now() + UNDO_MS, toast: 0 }
  entry.toast = toast(text, { ms: UNDO_MS, action: { label: '되돌리기', run: () => void runUndo(entry) } })
  lastUndo = entry
}

async function runUndo(entry: NonNullable<typeof lastUndo>) {
  if (lastUndo !== entry) return
  lastUndo = null
  dismissToast(entry.toast)
  try {
    await entry.run()
    toast('되돌렸어요')
  } catch (e) {
    toastError(e, '되돌리지 못했어요')
  }
}

/** 키보드 되돌리기: 6초 안에 한 동작만 */
export function undoLast(): boolean {
  if (!lastUndo || lastUndo.until < Date.now()) return false
  void runUndo(lastUndo)
  return true
}

// ---------------------------------------------------------------- 화면 읽기 프로그램 안내

/** 화면이 바뀌거나(app.tsx) 순서를 옮겼을 때 읽어 줄 한 줄 */
export const [announcement, setAnnouncement] = createSignal('')
export function announce(text: string) {
  // 같은 문장을 두 번 알려도 다시 읽히게 한 번 비운다
  setAnnouncement('')
  queueMicrotask(() => setAnnouncement(text))
}

/**
 * 실패 이유를 사람이 읽을 한 줄로. 서버가 준 설명은 그대로, 끊김(브라우저마다 다른 영어 문장)·빈 응답·앞단의 HTML 오류 화면은
 * 우리말로 바꾼다
 */
export function reasonOf(e: unknown): string {
  const msg = (e instanceof Error ? e.message : String(e ?? '')).trim()
  if (e instanceof TypeError || /^(failed to fetch|load failed|fetch failed|networkerror|network error)/i.test(msg)) return '서버에 연결하지 못했어요'
  if (!msg || /^HTTP \d+$/.test(msg) || msg.startsWith('<') || msg.length > 160) return '서버에서 문제가 생겼어요'
  return msg
}

/** 실패를 알린다: '무엇을 못 했는지: 이유'. what은 온전한 문장으로 ('추가하지 못했어요'), 이유(e)는 오류거나 문장. 잇는 건 여기서만 */
export const toastError = (e: unknown, what?: string) => toast(what ? `${what}: ${reasonOf(e)}` : reasonOf(e), { tone: 'error' })

// ---------------------------------------------------------------- 대화상자

export type Dialog =
  | { kind: 'prompt'; title: string; placeholder?: string; initial?: string; confirm: string; resolve: (v: string | null) => void }
  | { kind: 'confirm'; title: string; body?: string; confirm: string; danger?: boolean; resolve: (v: boolean) => void }

export const [dialog, setDialog] = createSignal<Dialog | null>(null)

export const askText = (o: { title: string; placeholder?: string; initial?: string; confirm?: string }) =>
  new Promise<string | null>((resolve) => setDialog({ kind: 'prompt', confirm: '확인', ...o, resolve }))

export const askConfirm = (o: { title: string; body?: string; confirm?: string; danger?: boolean }) =>
  new Promise<boolean>((resolve) => setDialog({ kind: 'confirm', confirm: '확인', ...o, resolve }))

// ---------------------------------------------------------------- 데스크톱 오른쪽 패널

export type Panel = 'queue' | 'lyrics' | null
const saved = (() => {
  try {
    return (localStorage.getItem('midify.panel') as Panel) ?? null
  } catch {
    return null
  }
})()
const [panel, setPanelRaw] = createSignal<Panel>(saved)
export { panel }
export function setPanel(p: Panel) {
  setPanelRaw(p)
  try {
    if (p) localStorage.setItem('midify.panel', p)
    else localStorage.removeItem('midify.panel')
  } catch {
    /* 저장 안 돼도 그만 */
  }
}
export const togglePanel = (p: Exclude<Panel, null>) => setPanel(panel() === p ? null : p)
