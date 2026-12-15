import { afterAll, beforeEach, expect, test } from 'bun:test'
import { setLang } from './i18n.ts'
import { reasonOf, toastError, toasts, undoable, undoLast } from './ui.ts'

beforeEach(() => setLang('ko'))
afterAll(() => setLang(null))

test('실패 이유: 서버 설명은 그대로, 끊김·빈 응답·HTML 오류 화면은 우리말로', () => {
  expect(reasonOf(new Error('이미 있는 이름이에요'))).toBe('이미 있는 이름이에요')
  for (const m of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) expect(reasonOf(new Error(m))).toBe('서버에 연결하지 못했어요')
  expect(reasonOf(new TypeError('무엇이든'))).toBe('서버에 연결하지 못했어요')
  for (const m of ['', 'HTTP 500', '<!DOCTYPE html><html>502</html>']) expect(reasonOf(new Error(m))).toBe('서버에서 문제가 생겼어요')
})

test('실패 이유는 화면 언어를 따른다', () => {
  setLang('en')
  toastError(new TypeError('Failed to fetch'), 'Added')
  expect(toasts.at(-1)?.text).toBe("Added: Couldn't reach the server")
  setLang('ja')
  expect(reasonOf(new Error('HTTP 500'))).toBe('サーバーで問題が発生しました')
})

test('실패 알림: 무엇을 못 했는지와 이유를 한 번만 잇는다. 이유는 오류여도 문장이어도', () => {
  toastError(new Error('HTTP 500'), '큐에 넣지 못했어요')
  expect(toasts.at(-1)?.text).toBe('큐에 넣지 못했어요: 서버에서 문제가 생겼어요')
  toastError('그사이 큐가 바뀌어서 다시 불러왔어요', '큐에서 빼지 못했어요')
  expect(toasts.at(-1)?.text).toBe('큐에서 빼지 못했어요: 그사이 큐가 바뀌어서 다시 불러왔어요')
  toastError(new Error('앨범을 찾지 못했어요'))
  expect(toasts.at(-1)?.text).toBe('앨범을 찾지 못했어요')
})

const settle = () => new Promise((r) => setTimeout(r, 0))
const last = () => toasts.at(-1)

test('되돌리기: 됐을 때만 되돌렸다고 알린다', async () => {
  undoable('큐에서 뺌: 곡', async () => {})
  expect(undoLast()).toBe(true)
  await settle()
  expect([last()?.tone, last()?.text]).toEqual(['info', '되돌렸어요'])

  undoable('큐에서 뺌: 곡', async () => {
    throw new TypeError('Failed to fetch')
  })
  undoLast()
  await settle()
  expect([last()?.tone, last()?.text]).toEqual(['error', '되돌리지 못했어요: 서버에 연결하지 못했어요'])
  expect(undoLast()).toBe(false) // 같은 동작을 두 번 되돌리지 않는다
})
