import { afterAll, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LANGS, pickLang, SERVER_TEXT, serverMessage, setLang, tr } from './i18n.ts'
import { MESSAGES, SERVER_ERRORS } from './messages.ts'

afterAll(() => setLang(null))

const HANGUL = /[가-힣]/
type Fn = (...a: unknown[]) => string
const all = Object.entries(MESSAGES) as [string, Record<(typeof LANGS)[number], string | Fn>][]
const SRC = join(import.meta.dir, '..')
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
/** 주석은 한국어로 쓴다 → 빼고 본다 */
const code = (f: string) => readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, '')

test('기기 언어: 우리가 가진 첫 언어, 없으면 영어', () => {
  expect(pickLang(['ja-JP', 'en-US'])).toBe('ja')
  expect(pickLang(['fr-FR', 'ko'])).toBe('ko')
  expect(pickLang(['fr-FR', 'de'])).toBe('en')
  expect(pickLang([])).toBe('en')
})

test('모든 문구에 세 언어가 있고, 영어·일본어에 한국어가 섞이지 않는다', () => {
  for (const [key, m] of all) {
    for (const l of LANGS) {
      const v = m[l]
      const text = typeof v === 'string' ? v : String(v)
      expect(text.trim().length, `${key}.${l}`).toBeGreaterThan(0)
      if (l !== 'ko') expect(HANGUL.test(text), `${key}.${l}: ${text}`).toBe(false)
    }
  }
})

test('값이 들어가는 문구는 세 언어가 같은 값을 쓴다', () => {
  // 넣은 값이 결과에 나오는지로 본다 (한 언어에서 값을 빼먹은 것을 잡는다)
  const swap = (args: unknown[], i: number, v: unknown) => args.map((a, k) => (k === i ? v : a))
  const shows = (fn: Fn, args: unknown[], i: number) => [typeof args[i] === 'number' ? 88 : 'ZZ', false].some((v) => fn(...args) !== fn(...swap(args, i, v)))
  for (const [key, m] of all) {
    if (typeof m.ko === 'string' || key === 'admin.card') continue
    const n = (m.ko as Fn).length
    // 글자 자리에 숫자를 넣어도 문구는 만들어진다. 나라 이름처럼 글자 메서드를 쓰는 건 글자로
    const args = Array.from({ length: n }, (_, i) => (/count|time|seeAll|added|cleared|failed|pending|saving|seconds|plays|download|artistSub|admin\.count/.test(key) ? 77 + i : `Q${i}`))
    for (let i = 0; i < n; i++) {
      const used = LANGS.map((l) => shows(m[l] as Fn, args, i))
      expect(new Set(used).size, `${key} 값 ${i}: ${used}`).toBe(1)
      expect(used[0], `${key} 값 ${i}`).toBe(true)
    }
  }
})

test('영어 단수·복수', () => {
  setLang('en')
  expect(tr('count.songs', 1)).toBe('1 song')
  expect(tr('count.songs', 2)).toBe('2 songs')
  expect(tr('home.chart', 'United States')).toBe('Top songs in the United States')
  setLang('ko')
  expect(tr('nav.backTo', '검색')).toBe('검색으로 돌아가기')
  expect(tr('nav.backTo', '아티스트')).toBe('아티스트로 돌아가기')
})

test('서버 오류: 한국어는 서버 문장 그대로, 다른 언어는 코드로 옮긴다', () => {
  const body = { error: 'bad_credentials', message: '아이디나 비밀번호가 맞지 않아요' }
  setLang('ko')
  expect(serverMessage(body)).toBe(body.message)
  setLang('en')
  expect(serverMessage(body)).toBe('Wrong username or password')
  expect(serverMessage({ error: 'rate_limited', message: '…', retryAfterSec: 1 })).toContain('in 1 second')
  // 모르는 코드는 서버 문장이라도 보여 준다
  expect(serverMessage({ error: 'new_code', message: '서버 말' })).toBe('서버 말')
  expect(serverMessage(null)).toBeNull()
})

test('서버가 짧은 영어만 보내는 오류도 문장으로 보여 준다', () => {
  setLang('ko')
  expect(serverMessage('not found')).toBe('이미 없어졌거나 찾을 수 없어요')
  setLang('ja')
  expect(serverMessage('queue changed')).toBe(tr('queue.changed'))
  const root = join(SRC, '../../server/src/routes')
  const sent = new Set<string>()
  for (const f of (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')))
    for (const m of readFileSync(join(root, f), 'utf8').matchAll(/status\([45]\d\d, '([^']+)'\)/g)) sent.add(m[1]!)
  expect(sent.size).toBeGreaterThan(5)
  expect([...sent].filter((t) => !(t in SERVER_TEXT))).toEqual([])
})

test('서버가 보내는 오류 코드가 모두 옮겨져 있다', () => {
  const root = join(SRC, '../../server/src')
  const codes = new Set<string>()
  for (const f of (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')))
    for (const m of readFileSync(join(root, f), 'utf8').matchAll(/error: '([a-z_]+)', message/g)) codes.add(m[1]!)
  expect(codes.size).toBeGreaterThan(5)
  expect([...codes].filter((c) => !(c in SERVER_ERRORS))).toEqual([])
})

test('화면 코드에 한국어 문구가 남아 있지 않다 (문구는 messages.ts로)', () => {
  // 설치 안내는 언어별로 통째로, 이어 그리는 문장(byLang)은 그 자리에, fx.ts는 개발용 로그
  const SKIP = ['lib/messages.ts', 'lib/i18n.ts', 'routes/Install.tsx', 'player/fx.ts']
  const left = files
    .filter((f) => !SKIP.includes(f))
    .flatMap((f) =>
      code(f)
        .replace(/ko: \(\) =>[\s\S]*?(?=\ben: \(\) =>)/g, '')
        .split('\n')
        .filter((l) => HANGUL.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    )
  expect(left).toEqual([])
})

test('안 쓰는 문구가 없다', () => {
  const text = files.filter((f) => f !== 'lib/messages.ts').map(code).join('\n')
  const dynamic = /^(play\.repeat\.|home\.reason\.|keys\.group\.)/
  expect(Object.keys(MESSAGES).filter((k) => !dynamic.test(k) && !text.includes(`'${k}'`))).toEqual([])
})
