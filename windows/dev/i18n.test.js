// ui/i18n.js: 세 언어가 다 있는지, 화면에서 쓰는 키가 다 있는지, 사전 밖에 남은 한국어가 없는지, 언어 정하기.
// (ui/ 안에 두면 앱에 실리므로 여기 둔다) cd windows && bun run test
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

const UI = join(import.meta.dir, '../ui')
const read = (f) => readFileSync(join(UI, f), 'utf8')
const LANGS = ['ko', 'en', 'ja']
const HANGUL = /[가-힣]/

/** 앱이 넣어 주는 값·기기 언어를 흉내 내 사전을 켠다 */
function load({ desktop, languages = [] } = {}) {
  const root = {}
  const window = { __MIDIFY_DESKTOP__: desktop }
  runInNewContext(read('i18n.js'), { window, navigator: { languages }, document: { documentElement: root, querySelectorAll: () => [] } })
  return { I18N: window.I18N, root }
}
const { TEXT } = load().I18N

const strip = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
const pages = readdirSync(UI).filter((f) => /\.(html|js)$/.test(f) && f !== 'i18n.js')
const sources = pages.map((f) => [f, strip(read(f))])

test('모든 문구에 세 언어가 있고 자리 표시자가 같다', () => {
  const slots = (s) => (s.match(/\{\w+\}/g) ?? []).sort()
  for (const [key, m] of Object.entries(TEXT)) {
    expect(Object.keys(m), key).toEqual(LANGS)
    for (const l of LANGS) {
      expect(m[l]?.trim(), `${key}.${l}`).toBeTruthy()
      expect(slots(m[l]), `${key}.${l}`).toEqual(slots(m.ko))
      if (l !== 'ko') expect(m[l], `${key}.${l}`).not.toMatch(HANGUL)
    }
  }
})

test('화면에서 쓰는 키는 모두 사전에 있고, 안 쓰는 문구는 없다', () => {
  const groups = new Set(Object.keys(TEXT).map((k) => k.split('.')[0]))
  const used = new Set()
  for (const [f, s] of sources) {
    for (const [, key] of s.matchAll(/data-i18n(?:-label|-title)?="([^"]*)"/g)) {
      expect(TEXT, `${f}: ${key}`).toHaveProperty([key])
      used.add(key)
    }
    if (!f.endsWith('.js')) continue
    for (const [, key] of s.matchAll(/'([a-z]+\.[A-Za-z]+)'/g)) {
      if (!groups.has(key.split('.')[0])) continue
      expect(TEXT, `${f}: ${key}`).toHaveProperty([key])
      used.add(key)
    }
  }
  expect(Object.keys(TEXT).filter((k) => !used.has(k))).toEqual([])
})

test('사전 밖에 한국어가 남아 있지 않고, 화면마다 사전을 먼저 싣는다', () => {
  for (const [f, s] of sources) {
    expect(s.split('\n').filter((l) => HANGUL.test(l)), f).toEqual([])
    if (f.endsWith('.html')) expect(s.match(/<script src="[^"]+"/g)?.[0], f).toBe('<script src="i18n.js"')
  }
})

test('안내가 말하는 ‘종료’는 실제 버튼 글자와 같다', () => {
  for (const l of LANGS) expect(TEXT['mini.hint'][l]).toContain(TEXT['mini.quit'][l])
})

test('앱이 알려 준 언어 → 기기 언어 → 영어', () => {
  expect(load({ desktop: { lang: 'ja' }, languages: ['ko-KR'] }).root.lang).toBe('ja')
  expect(load({ languages: ['ko-KR', 'en'] }).root.lang).toBe('ko')
  expect(load({ languages: ['fr-FR'] }).root.lang).toBe('en')
  expect(load({ desktop: { version: '0.2.1' } }).root.lang).toBe('en') // lang을 안 주는 예전 값
})

test('바꾸기: 바뀌었을 때만 true, 없거나 모르는 값이면 그대로', () => {
  const { I18N, root } = load({ desktop: { lang: 'ko' } })
  for (const v of [undefined, null, 'fr', 3, 'ko']) expect(I18N.set(v)).toBe(false)
  expect(I18N.t('update.ready', { version: '0.2.2' })).toBe('새 버전 v0.2.2 준비됨')
  expect(I18N.set('en')).toBe(true)
  expect(root.lang).toBe('en')
  expect(I18N.t('update.ready', { version: '$&' })).toBe('v$& is ready')
})
