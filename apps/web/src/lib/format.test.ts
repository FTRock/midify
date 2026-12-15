import { afterAll, beforeEach, expect, test } from 'bun:test'
import { COUNTRIES, dayLabel, fmtAgo, fmtTotal } from './format.ts'
import { setLang } from './i18n.ts'

beforeEach(() => setLang('ko'))
afterAll(() => setLang(null))

// 이 기기 시간대 기준 (테스트도 기기 시간대로 날짜를 만든다)
const now = new Date(2026, 11, 7, 15, 0) // 2026-12-07 (월) 오후 3시
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString()

test('들은 때 짧게: 분 · 시간 · 어제 · 며칠 전 · 날짜', () => {
  expect(fmtAgo(new Date(now.getTime() - 20_000).toISOString(), now)).toBe('방금')
  expect(fmtAgo(at(2026, 12, 7, 14, 48), now)).toBe('12분 전')
  expect(fmtAgo(at(2026, 12, 7, 9, 30), now)).toBe('5시간 전')
  // 한 시간 안이면 자정을 넘어도 분으로, 넘으면 '어제'
  expect(fmtAgo(at(2026, 12, 6, 23, 50), new Date(2026, 11, 7, 0, 30))).toBe('40분 전')
  expect(fmtAgo(at(2026, 12, 6, 22, 50), new Date(2026, 11, 7, 0, 30))).toBe('어제')
  expect(fmtAgo(at(2026, 12, 3), now)).toBe('4일 전')
  expect(fmtAgo(at(2026, 11, 3), now)).toBe('11월 3일')
  expect(fmtAgo(at(2025, 11, 3), now)).toBe('2025년 11월 3일')
})

test('재생 기록 날짜 묶음: 오늘 · 어제 · 이번 주는 요일 · 그 전은 날짜', () => {
  expect(dayLabel(at(2026, 12, 7, 1), now)).toBe('오늘')
  expect(dayLabel(at(2026, 12, 6), now)).toBe('어제')
  expect(dayLabel(at(2026, 12, 3), now)).toBe('목요일')
  expect(dayLabel(at(2026, 11, 3), now)).toBe('11월 3일 (화)')
  expect(dayLabel(at(2025, 11, 3), now)).toBe('2025년 11월 3일')
})

test('영어·일본어 날짜와 시간', () => {
  setLang('en')
  expect(fmtAgo(at(2026, 12, 7, 14, 48), now)).toBe('12 min ago')
  expect(fmtAgo(at(2026, 12, 3), now)).toBe('4 days ago')
  expect(fmtAgo(at(2026, 11, 3), now)).toBe('Nov 3')
  expect(fmtAgo(at(2025, 11, 3), now)).toBe('Nov 3, 2025')
  expect(dayLabel(at(2026, 12, 3), now)).toBe('Thursday')
  expect(dayLabel(at(2026, 11, 3), now)).toBe('Tue, Nov 3')
  expect(fmtTotal(3900)).toBe('1 hr 5 min')
  expect(COUNTRIES.kr!.name).toBe('South Korea')
  setLang('ja')
  expect(fmtAgo(at(2026, 12, 7, 9, 30), now)).toBe('5時間前')
  expect(fmtAgo(at(2026, 11, 3), now)).toBe('11月3日')
  expect(fmtAgo(at(2025, 11, 3), now)).toBe('2025年11月3日')
  expect(dayLabel(at(2026, 12, 3), now)).toBe('木曜日')
  expect(dayLabel(at(2026, 11, 3), now)).toBe('11月3日(火)')
  expect(fmtTotal(3900)).toBe('1時間5分')
  expect(COUNTRIES.kr!.name).toBe('韓国')
})
