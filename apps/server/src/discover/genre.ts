/**
 * 장르 묶음. iTunes 장르 이름(primaryGenreName)은 표기가 제각각이다: 'Hip-Hop/Rap' · 'Hip-Hop' · 'Korean Hip-Hop' · '힙합/랩'
 * (US·KR 스토어가 섞이고 YouTube 곡은 장르가 없다). 이름을 묶음으로 모으고 묶음끼리 가까운지 정해서,
 * 자동 재생이 지금 곡과 분위기가 먼 곡(감성 힙합 → 메탈)을 붙이지 않게 한다 (discover/recommend.ts).
 * 모르는 이름은 null: 판단하지 않는다 (막지 않음). 외부 요청 없음
 */
export type Family =
  | 'hiphop'
  | 'rnb'
  | 'kpop'
  | 'jpop'
  | 'pop'
  | 'rock'
  | 'metal'
  | 'electronic'
  | 'calm'
  | 'jazz'
  | 'folk'
  | 'latin'
  | 'holiday'
  | 'world'
  | 'kids'
  | 'religious'

/** 묶음 → 그 묶음으로 치는 장르 이름 (대소문자·띄어쓰기는 무시) */
const LABELS: Record<Family, string[]> = {
  hiphop: [
    'Hip-Hop/Rap', 'Hip-Hop', 'Hip Hop', 'Rap', 'Korean Hip-Hop', 'K-Hip-Hop', 'Underground Rap', 'Alternative Rap',
    'Gangsta Rap', 'Hardcore Rap', 'Trap', 'East Coast Rap', 'West Coast Rap', 'Dirty South', 'UK Hip-Hop', 'Old School Rap',
    '힙합/랩', '힙합', '랩', '국내 힙합',
  ],
  rnb: ['R&B/Soul', 'R&B', 'Soul', 'Contemporary R&B', 'Neo-Soul', 'Funk', 'Korean R&B', '알앤비/소울', 'R&B/소울', '알앤비', '소울'],
  kpop: ['K-Pop', 'Korean Pop', 'Korean Ballad', '케이팝', '가요', '발라드'],
  jpop: ['J-Pop', 'Anime', 'Kayokyoku', 'Enka', '애니메이션'],
  pop: ['Pop', 'Dance', 'Teen Pop', 'Adult Contemporary', 'Vocal', 'Vocal Pop', 'C-Pop', 'Mandopop', 'Cantopop', '팝', '댄스'],
  rock: [
    'Rock', 'Alternative', 'Indie Rock', 'Pop/Rock', 'Soft Rock', 'Rock & Roll', 'Korean Rock', 'Korean Indie', 'Britpop',
    'Prog-Rock/Art Rock', 'Psychedelic', 'Arena Rock', 'American Trad Rock', 'J-Rock', 'Adult Alternative', 'College Rock',
    'New Wave', 'Punk', 'Grunge', '록', '한국 록', '얼터너티브', '인디 록', '모던 록', '인디', '펑크',
  ],
  metal: [
    'Metal', 'Heavy Metal', 'Hard Rock', 'Metalcore', 'Death Metal/Black Metal', 'Hair Metal', '메탈', '헤비메탈', '하드 록', '록/메탈',
  ],
  electronic: [
    'Electronic', 'Electronica', 'Techno', 'House', 'Dubstep', 'Trance', 'Drum & Bass', 'EDM', 'Downtempo', 'IDM/Experimental',
    'Breakbeat', 'Hardstyle', 'Electro', 'Hardcore', 'Garage', 'Jungle/Drum\'n\'bass', '일렉트로닉', '일렉트로니카',
  ],
  calm: [
    'Instrumental', 'New Age', 'Easy Listening', 'Soundtrack', 'TV Soundtrack', 'Original Score', 'Film Soundtrack', 'Classical',
    'Ambient', 'Lounge', 'Meditation', 'Relaxation', 'Piano', '뉴에이지', '클래식', '사운드트랙', '연주곡', '이지 리스닝',
  ],
  jazz: ['Jazz', 'Blues', 'Vocal Jazz', 'Smooth Jazz', 'Bossa Nova', '재즈', '블루스'],
  folk: ['Folk', 'Country', 'Singer/Songwriter', 'Korean Folk-Pop', 'Americana', 'Bluegrass', 'Contemporary Folk', '포크', '컨트리', '싱어송라이터'],
  latin: ['Latin', 'Urbano latino', 'Contemporary Latin', 'Baile Funk', 'Reggaeton', 'Pop Latino', 'Latin Urban', '라틴'],
  holiday: ['Holiday', 'Christmas', '크리스마스', '캐럴'],
  world: ['Worldwide', 'World', 'Reggae', 'African', 'Afrobeats', '월드뮤직'],
  kids: ["Children's Music", '어린이'],
  religious: ['Christian & Gospel', 'Christian', 'Gospel', 'CCM', '종교음악'],
}

const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

const byLabel = new Map<string, Family>()
for (const [family, labels] of Object.entries(LABELS) as [Family, string[]][]) for (const l of labels) byLabel.set(key(l), family)

/** 장르 이름 → 묶음. 모르면 null ('Christmas: Pop'처럼 앞머리로 아는 것도 있다) */
export function familyOf(genre: string | null | undefined): Family | null {
  if (!genre) return null
  const k = key(genre)
  const hit = byLabel.get(k)
  if (hit) return hit
  if (k.startsWith('christmas') || k.startsWith('holiday')) return 'holiday'
  return null
}

/**
 * 이어 들어도 어색하지 않은 묶음 (서로 그렇다). K-Pop·Pop은 여러 장르를 품는 이름이라 가까운 곳이 많고,
 * 힙합은 R&B·팝 쪽, 메탈은 락하고만 가깝다
 */
const NEAR: [Family, Family[]][] = [
  ['kpop', ['pop', 'jpop', 'hiphop', 'rnb', 'rock', 'electronic', 'folk', 'calm']],
  ['pop', ['jpop', 'rnb', 'hiphop', 'rock', 'electronic', 'folk', 'latin', 'holiday']],
  ['jpop', ['rock', 'electronic', 'calm']],
  ['hiphop', ['rnb']],
  ['rnb', ['jazz']],
  ['rock', ['metal', 'folk']],
  ['calm', ['jazz', 'folk']],
]
const near = new Map<Family, Set<Family>>()
const link = (a: Family, b: Family) => {
  const s = near.get(a) ?? new Set<Family>()
  s.add(b)
  near.set(a, s)
}
for (const [a, bs] of NEAR) {
  for (const b of bs) {
    link(a, b)
    link(b, a)
  }
}

/** 그 묶음과 이어 들을 만한 묶음 (자기 포함) */
export const closeTo = (f: Family): Set<Family> => new Set([f, ...(near.get(f) ?? [])])

/**
 * 추천해도 되는 묶음. families = 시드들의 묶음 (최근 곡부터, 모르는 건 뺀 것)
 * - latest (자동 재생): 최근 시드 셋 모두와 가까운 묶음 (흐름이 섞였어도 공통 분모). 가장 최근 곡의 묶음은 늘 된다.
 *   힙합 → 힙합 → K-Pop이면 락은 안 된다: K-Pop과는 가깝지만 힙합과는 멀다
 * - all (홈 화면): 시드 어느 하나와 가까우면
 * 시드 묶음을 하나도 모르면 null: 거르지 않는다
 */
export function allowedFamilies(families: Family[], mode: 'latest' | 'all' = 'latest'): Set<Family> | null {
  if (families.length === 0) return null
  if (mode === 'all') return new Set(families.flatMap((f) => [...closeTo(f)]))
  const [latest, ...rest] = families.slice(0, 3)
  const allowed = closeTo(latest!)
  for (const f of rest) {
    const c = closeTo(f)
    for (const x of [...allowed]) if (!c.has(x)) allowed.delete(x)
  }
  allowed.add(latest!)
  return allowed
}
