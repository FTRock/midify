/**
 * 맥 앱 문구 검사 (Midify/Resources/Localizable.xcstrings). 맥 없이도 돈다: bun test ./macos/strings.test.ts
 * Xcode는 빠진 번역을 빌드 오류로 알려 주지 않는다: 카탈로그에 없는 문구는 모든 언어에서 한국어로, 한국어 값이 빠진 복수형 문구는
 * 한국어 화면에서도 영어로 나온다 (Core/Language.swift)
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, 'Midify')
const HANGUL = /[가-힣]/
type Unit = {
  stringUnit?: { state: string; value: string }
  substitutions?: Record<string, { argNum?: number }>
  /** 문구 전체가 복수형으로 갈리는 것 (1 song · 2 songs) */
  variations?: { plural?: Record<string, Unit> }
}
type Entry = { shouldTranslate?: boolean; localizations?: Record<string, Unit> }
const strings: Record<string, Entry> = JSON.parse(readFileSync(join(ROOT, 'Resources/Localizable.xcstrings'), 'utf8')).strings
const entries = Object.entries(strings).filter(([, e]) => e.shouldTranslate !== false)

/** 문구가 쓰는 값들의 자리 번호 (어순이 달라 %2$@가 먼저 와도 된다) */
function slots(u: Unit): number[] {
  let next = 1
  const used = new Set<number>()
  for (const m of (u.stringUnit?.value ?? '').replaceAll('%%', '').matchAll(/%(?:(\d+)\$)?(?:#@(\w+)@|@|l{0,2}[duf])/g)) {
    const auto = next++
    used.add(m[1] ? Number(m[1]) : m[2] ? (u.substitutions?.[m[2]]?.argNum ?? auto) : auto)
  }
  return [...used].sort()
}

test('모든 문구에 세 언어가 있고, 영어·일본어에 한국어가 섞이지 않는다', () => {
  expect(entries.length).toBeGreaterThan(100)
  for (const [key, e] of entries) {
    for (const l of ['ko', 'en', 'ja']) {
      const at = e.localizations?.[l]
      const plural = at?.variations?.plural
      if (plural) expect(Object.keys(plural), `${key} (${l})`).toContain('other')
      for (const u of plural ? Object.values(plural) : [at]) {
        expect(u?.stringUnit?.state, `${key} (${l})`).toBe('translated')
        expect(u!.stringUnit!.value.trim().length, `${key} (${l})`).toBeGreaterThan(0)
        expect(slots(u!), `${key} (${l}): 값 자리`).toEqual(slots(e.localizations!.ko!))
      }
      if (l !== 'ko') expect(HANGUL.test(JSON.stringify(at)), `${key} (${l})`).toBe(false)
    }
  }
})

/** Swift 코드의 문자열들. 끼워 넣은 값 \(…)은 \0으로, 주석은 건너뛴다 */
function literals(src: string): { text: string; before: string }[] {
  const out: { text: string; before: string }[] = []
  const read = (i: number): [string, number] => {
    let s = ''
    while (i < src.length && src[i] !== '"' && src[i] !== '\n') {
      if (src[i] === '\\' && src[i + 1] === '(') {
        let depth = 1
        i += 2
        while (depth && i < src.length) {
          if (src[i] === '"') {
            const at = i
            const [t, end] = read(i + 1)
            out.push({ text: t, before: src.slice(src.lastIndexOf('\n', at) + 1, at) })
            i = end
            continue
          }
          depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0
          i++
        }
        s += '\0'
      } else if (src[i] === '\\') (s += src[i + 1] === 'n' ? '\n' : src[i + 1]), (i += 2)
      else s += src[i++]
    }
    return [s, i + 1]
  }
  for (let i = 0; i < src.length; ) {
    if (src.startsWith('//', i)) i = (src.indexOf('\n', i) + 1 || src.length)
    else if (src.startsWith('/*', i)) i = (src.indexOf('*/', i) + 2 || src.length)
    else if (src[i] === '"') {
      const [t, end] = read(i + 1)
      out.push({ text: t, before: src.slice(src.lastIndexOf('\n', i) + 1, i) })
      i = end
    } else i++
  }
  return out
}

test('코드의 한국어 문구가 모두 카탈로그에 있다', () => {
  const known = new Set(Object.keys(strings).map((k) => k.replace(/%%|%(?:\d+\$)?(?:@|l{0,2}[duf])/g, (m) => (m === '%%' ? '%' : '\0'))))
  // 로그(받아 보는 사람이 같다. PlayerEngine의 transition도)와, 늘 그 언어로 적는 언어 이름은 옮기지 않는다
  const skip = /defaultValue: $|\b(NSLog|print|log|transition|logger\.\w+|fatalError|assertionFailure)\(.*$/
  const missing = (readdirSync(ROOT, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.swift'))
    .flatMap((f) =>
      literals(readFileSync(join(ROOT, f), 'utf8'))
        .filter((l) => HANGUL.test(l.text) && !known.has(l.text) && !skip.test(l.before) && l.text !== '한국어')
        .map((l) => `${f}: ${l.text.replaceAll('\0', '…')}`),
    )
  expect(missing).toEqual([])
})
