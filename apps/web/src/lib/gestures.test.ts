import { afterEach, beforeEach, expect, test } from 'bun:test'
import { longPress } from './gestures.ts'

/**
 * 길게 누르기와 안드로이드 contextmenu의 순서. 안드로이드는 contextmenu를 우리 타이머보다 먼저도 나중에도 보낼 수 있고
 * (기기의 '길게 누르기 시간' 설정), 나중에 올 땐 누르던 요소가 아니라 방금 열린 메뉴의 뒤 배경으로 온다
 */
const g = globalThis as { window?: unknown }
const before = g.window
let win: EventTarget
beforeEach(() => void (g.window = win = new EventTarget()))
afterEach(() => {
  if (before === undefined) delete g.window
  else g.window = before
})

const touch = (type: string, ...at: [number, number][]) =>
  Object.assign(new Event(type, { cancelable: true }), { touches: at.map(([clientX, clientY]) => ({ clientX, clientY })) })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 메뉴의 뒤 배경으로 온 contextmenu: window를 먼저 지나간다. 배경까지 가면(=메뉴가 닫힌다) false */
const eaten = () => !win.dispatchEvent(new Event('contextmenu', { cancelable: true }))

const MS = 20
function row() {
  const el = new EventTarget()
  let opened = 0
  longPress(el as HTMLElement, () => void opened++, MS)
  return { el, opened: () => opened }
}

test('메뉴를 연 뒤 손을 떼기 전에 온 contextmenu는 먹는다 (연 메뉴가 닫히지 않게)', async () => {
  const r = row()
  r.el.dispatchEvent(touch('touchstart', [10, 10]))
  await wait(MS + 15)
  expect(r.opened()).toBe(1)
  expect(eaten()).toBe(true)
  // 뗄 때 click(재생)도 생기지 않는다
  expect(r.el.dispatchEvent(touch('touchend'))).toBe(false)
  expect(eaten()).toBe(true)
})

test('contextmenu가 먼저 오면 타이머는 꺼진다 (메뉴는 onContextMenu가 한 번만 연다)', async () => {
  const r = row()
  r.el.dispatchEvent(touch('touchstart', [10, 10]))
  r.el.dispatchEvent(new Event('contextmenu', { cancelable: true }))
  await wait(MS + 15)
  expect(r.opened()).toBe(0)
  expect(eaten()).toBe(false)
})

test('손을 뗀 뒤 조금 지나면 풀린다 (다음 우클릭·길게 누르기를 막지 않게). touchcancel로 끝나도', async () => {
  for (const end of ['touchend', 'touchcancel']) {
    const r = row()
    r.el.dispatchEvent(touch('touchstart', [10, 10]))
    await wait(MS + 15)
    r.el.dispatchEvent(touch(end))
    expect(eaten()).toBe(true)
    await wait(650)
    expect(eaten()).toBe(false)
  }
})

test('움직이면 열지 않는다 (스크롤)', async () => {
  const r = row()
  r.el.dispatchEvent(touch('touchstart', [10, 10]))
  r.el.dispatchEvent(touch('touchmove', [10, 40]))
  await wait(MS + 15)
  expect(r.opened()).toBe(0)
})
