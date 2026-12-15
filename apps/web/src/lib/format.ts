import { lang, locale, tr } from './i18n.ts'
export const fmtTime = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export const fmtMs = (ms: number | null | undefined) => (ms ? fmtTime(ms / 1000) : '')

export const fmtTotal = (sec: number) => {
  const m = Math.round(sec / 60)
  return tr('time.total', Math.floor(m / 60), m % 60)
}

const DAY = 86_400_000
/** 그 날 0시까지 며칠 (오늘 0, 어제 1). 시간대는 이 기기 기준 */
const daysAgo = (d: Date, now: Date) =>
  Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY)

/** 날짜: '11월 3일' (올해) · '2025년 11월 3일'. 다른 언어는 'Nov 3' · '11月3日' */
const fmtDate = (d: Date, now: Date, weekday = false) =>
  d.toLocaleDateString(locale(), {
    ...(d.getFullYear() === now.getFullYear() ? (weekday ? { weekday: 'short' as const } : {}) : { year: 'numeric' as const }),
    month: lang() === 'en' ? 'short' : 'long',
    day: 'numeric',
  })

/** 들은 때 짧게: '방금' · '12분 전' · '3시간 전' · '어제' · '4일 전' · '11월 3일' · '2025년 11월 3일' */
export function fmtAgo(iso: string, now = new Date()) {
  const d = new Date(iso)
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000)
  if (min < 1) return tr('time.justNow')
  if (min < 60) return tr('time.minAgo', min)
  const days = daysAgo(d, now)
  if (days === 0) return tr('time.hourAgo', Math.floor(min / 60))
  if (days === 1) return tr('time.yesterday')
  if (days < 7) return tr('time.dayAgo', days)
  return fmtDate(d, now)
}

/** 재생 기록의 날짜 묶음 제목: '오늘' · '어제' · '수요일'(이번 주) · '11월 3일 (월)' · '2025년 11월 3일' */
export function dayLabel(iso: string, now = new Date()) {
  const d = new Date(iso)
  const days = daysAgo(d, now)
  if (days === 0) return tr('time.today')
  if (days === 1) return tr('time.yesterday')
  if (days < 7) return d.toLocaleDateString(locale(), { weekday: 'long' })
  return fmtDate(d, now, true)
}

/** '오후 3:07' */
export const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })

export function greeting(d = new Date()) {
  const h = d.getHours()
  if (h < 5) return tr('greet.late')
  if (h < 11) return tr('greet.morning')
  if (h < 17) return tr('greet.afternoon')
  if (h < 22) return tr('greet.evening')
  return tr('greet.night')
}

export const COUNTRIES: Record<string, { name: string; flag: string }> = {
  kr: { get name() { return tr('country.kr') }, flag: '🇰🇷' },
  us: { get name() { return tr('country.us') }, flag: '🇺🇸' },
  jp: { get name() { return tr('country.jp') }, flag: '🇯🇵' },
  gb: { get name() { return tr('country.gb') }, flag: '🇬🇧' },
  tw: { get name() { return tr('country.tw') }, flag: '🇹🇼' },
  de: { get name() { return tr('country.de') }, flag: '🇩🇪' },
  fr: { get name() { return tr('country.fr') }, flag: '🇫🇷' },
  br: { get name() { return tr('country.br') }, flag: '🇧🇷' },
  in: { get name() { return tr('country.in') }, flag: '🇮🇳' },
  au: { get name() { return tr('country.au') }, flag: '🇦🇺' },
  ca: { get name() { return tr('country.ca') }, flag: '🇨🇦' },
  mx: { get name() { return tr('country.mx') }, flag: '🇲🇽' },
}

export const STATUS_LABEL: Record<string, string> = {
  get pending() { return tr('status.pending') },
  get matching() { return tr('status.matching') },
  get downloading() { return tr('status.downloading') },
  get processing() { return tr('status.processing') },
  get failed() { return tr('status.failed') },
}
