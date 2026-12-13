/**
 * 장르 묶음. iTunes 장르 이름(primaryGenreName)은 표기가 제각각이다: 'Hip-Hop/Rap' · 'Hip-Hop' · 'Korean Hip-Hop' · '힙합/랩'
 * (US·KR 스토어가 섞이고 YouTube 곡은 장르가 없다). 이름을 묶음으로 모으고 묶음끼리 가까운지 정해서,
 * 자동 재생이 지금 곡과 분위기가 먼 곡(감성 힙합 → 메탈)을 붙이지 않게 한다 (discover/recommend.ts).
 * 모르는 이름은 null: 판단하지 않는다 (막지 않음). 외부 요청 없음
 *
 * 형식이지 장르가 아닌 이름(Instrumental · Soundtrack …)도 null이다: 리듬 게임 곡(Camellia)이 iTunes에선 Instrumental이라
 * '잔잔한 곡'으로 묶었더니 전자음악을 막고 K-Pop을 들였다 (2026-12). 이런 곡은 추천이 아티스트 · 함께 들은 곡으로 짐작한다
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
  // '댄스'는 KR 스토어 표기라 K-Pop 댄스곡이다 (US 'Dance'는 EDM: electronic)
  kpop: ['K-Pop', 'Korean Pop', 'Korean Ballad', '케이팝', '가요', '발라드', '댄스'],
  jpop: ['J-Pop', 'Anime', 'Kayokyoku', 'Enka', '애니메이션'],
  pop: ['Pop', 'Teen Pop', 'Adult Contemporary', 'Vocal', 'Vocal Pop', 'C-Pop', 'Mandopop', 'Cantopop', '팝'],
  rock: [
    'Rock', 'Alternative', 'Indie Rock', 'Pop/Rock', 'Soft Rock', 'Rock & Roll', 'Korean Rock', 'Korean Indie', 'Britpop',
    'Prog-Rock/Art Rock', 'Psychedelic', 'Arena Rock', 'American Trad Rock', 'J-Rock', 'Adult Alternative', 'College Rock',
    'New Wave', 'Punk', 'Grunge', '록', '한국 록', '얼터너티브', '인디 록', '모던 록', '인디', '펑크',
  ],
  metal: [
    'Metal', 'Heavy Metal', 'Hard Rock', 'Metalcore', 'Death Metal/Black Metal', 'Hair Metal', '메탈', '헤비메탈', '하드 록', '록/메탈',
  ],
  electronic: [
    'Electronic', 'Dance', 'Electronica', 'Techno', 'House', 'Dubstep', 'Trance', 'Drum & Bass', 'EDM', 'Downtempo', 'IDM/Experimental',
    'Breakbeat', 'Hardstyle', 'Electro', 'Hardcore', 'Garage', 'Jungle/Drum\'n\'bass', '일렉트로닉', '일렉트로니카',
  ],
  calm: ['New Age', 'Easy Listening', 'Classical', 'Ambient', 'Lounge', 'Meditation', 'Relaxation', 'Piano', '뉴에이지', '클래식', '이지 리스닝'],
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
 * 그 묶음을 듣다가 이어 들어도 어색하지 않은 묶음 (한쪽 방향: 서로 그렇지는 않다).
 * K-Pop을 듣다가 전자음악이 나오면 어색하지 않아도, 전자음악(리듬 게임 곡)을 듣다가 걸그룹 곡이 나오면 어색하다 (2026-12).
 * 힙합은 R&B · K-Pop · 팝 쪽, 메탈은 락하고만, 전자음악은 J-Pop(애니 · 게임 곡)까지만
 */
const NEAR: Record<Family, Family[]> = {
  hiphop: ['rnb', 'kpop', 'pop'],
  rnb: ['hiphop', 'kpop', 'pop', 'jazz'],
  kpop: ['pop', 'rnb', 'hiphop', 'jpop', 'rock', 'folk'],
  jpop: ['kpop', 'pop', 'rock', 'electronic'],
  pop: ['kpop', 'jpop', 'rnb', 'hiphop', 'rock', 'electronic', 'folk', 'latin', 'holiday'],
  rock: ['metal', 'folk', 'pop'],
  metal: ['rock'],
  electronic: ['jpop'],
  calm: ['jazz', 'folk'],
  jazz: ['rnb', 'calm'],
  folk: ['rock', 'calm', 'pop', 'kpop'],
  latin: ['pop'],
  holiday: ['pop'],
  world: [],
  kids: [],
  religious: [],
}

/** 그 묶음을 듣다가 이어 들을 만한 묶음 (자기 포함) */
export const closeTo = (f: Family): Set<Family> => new Set([f, ...NEAR[f]])

/**
 * 추천해도 되는 묶음. families = 시드들의 묶음 (최근 곡부터, 모르는 건 뺀 것)
 * - latest (자동 재생): 최근 시드 셋 모두에서 이어 들을 만한 묶음 (흐름이 섞였어도 공통 분모). 가장 최근 곡의 묶음은 늘 된다.
 *   힙합 → 힙합 → K-Pop이면 락은 안 된다: K-Pop 다음으론 되지만 힙합 다음으론 아니다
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
