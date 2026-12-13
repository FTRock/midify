import { describe, expect, test } from 'bun:test'
import { allowedFamilies, closeTo, familyOf } from '../../src/discover/genre.ts'

describe('장르 묶음', () => {
  test('표기가 달라도 같은 묶음 (US·KR 스토어, 대소문자·띄어쓰기)', () => {
    for (const g of ['Hip-Hop/Rap', 'Hip-Hop', 'Korean Hip-Hop', '힙합/랩', 'hip-hop/rap', ' Rap ']) expect(familyOf(g)).toBe('hiphop')
    for (const g of ['Rock', '록', '한국 록', 'Korean Rock', 'Indie Rock']) expect(familyOf(g)).toBe('rock')
    for (const g of ['Metal', 'Hard Rock', 'Heavy Metal']) expect(familyOf(g)).toBe('metal')
    // Apple 장르 트리에서 Hardcore·Garage는 Dance 밑이다 (하드코어 테크노·UK 개러지): 락이 아니다
    for (const g of ['Hardcore', 'Garage', 'Techno']) expect(familyOf(g)).toBe('electronic')
    expect(familyOf('Punk')).toBe('rock')
    expect(familyOf('Christmas: Pop')).toBe('holiday')
    // US 카탈로그의 Dance는 EDM, KR 스토어의 '댄스'는 K-Pop 댄스곡
    expect(familyOf('Dance')).toBe('electronic')
    expect(familyOf('댄스')).toBe('kpop')
    expect(familyOf('K-Pop')).toBe('kpop')
    expect(familyOf('Pop')).toBe('pop')
  })

  test('모르는 이름·장르 없음은 판단하지 않는다', () => {
    expect(familyOf(null)).toBeNull()
    expect(familyOf('')).toBeNull()
    expect(familyOf('Something New')).toBeNull()
    // 형식이지 장르가 아닌 이름: 리듬 게임 곡(Camellia)도 Instrumental이다
    for (const g of ['Instrumental', 'Soundtrack', 'TV Soundtrack', 'Original Score']) expect(familyOf(g)).toBeNull()
    expect(allowedFamilies([])).toBeNull()
  })

  test('이어 들을 만한 묶음은 한쪽 방향: K-Pop 다음 전자음악은 되지만 전자음악 다음 K-Pop은 아니다', () => {
    expect(closeTo('hiphop').has('rnb')).toBe(true)
    expect(closeTo('rnb').has('hiphop')).toBe(true)
    expect(closeTo('metal').has('rock')).toBe(true)
    expect(closeTo('hiphop').has('rock')).toBe(false)
    expect(closeTo('hiphop').has('metal')).toBe(false)
    expect(closeTo('pop').has('electronic')).toBe(true)
    expect(closeTo('electronic').has('kpop')).toBe(false)
    expect(closeTo('electronic').has('pop')).toBe(false)
    // 리듬 게임 곡(전자음악)을 듣는 중: 걸그룹 K-Pop은 안 된다
    expect(allowedFamilies(['electronic', 'electronic', 'electronic'])!.has('kpop')).toBe(false)
  })

  test('자동 재생: 최근 시드 셋 모두와 가까운 묶음만, 가장 최근 곡의 묶음은 늘', () => {
    // 감성 힙합을 듣는 중: 락·메탈은 안 된다
    const hiphop = allowedFamilies(['hiphop', 'hiphop', 'rnb'])!
    expect([...hiphop].sort()).toEqual(['hiphop', 'kpop', 'pop', 'rnb'])
    // K-Pop 하나만 보면 락도 되지만, 앞에 힙합이 있었으면 공통 분모만
    expect(allowedFamilies(['kpop'])!.has('rock')).toBe(true)
    expect(allowedFamilies(['kpop'])!.has('metal')).toBe(false)
    expect(allowedFamilies(['kpop', 'hiphop'])!.has('rock')).toBe(false)
    // 락으로 넘어갔으면 락은 된다 (공통 분모가 좁아도)
    const switched = allowedFamilies(['rock', 'hiphop'])!
    expect(switched.has('rock')).toBe(true)
    expect(switched.has('metal')).toBe(false)
    // 넷째 시드부터는 보지 않는다
    expect(allowedFamilies(['hiphop', 'hiphop', 'hiphop', 'rock'])).toEqual(allowedFamilies(['hiphop']))
  })

  test('홈 화면: 시드 어느 하나와 가까우면', () => {
    const home = allowedFamilies(['hiphop', 'rock'], 'all')!
    expect(home.has('rnb')).toBe(true)
    expect(home.has('metal')).toBe(true)
    expect(home.has('jazz')).toBe(false)
  })
})
