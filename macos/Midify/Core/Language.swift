import Foundation

/// 화면 언어. 문구는 Resources/Localizable.xcstrings에 있고 키는 한국어 원문이다 (같은 한국어가 다른 뜻이면 "menu.playback"처럼 따로 이름 붙인다).
/// 새 문구는 한국어 값도 적는다: 영어에 복수형(1 song · 2 songs)이 있는 키는 한국어 값이 없으면 한국어 화면에도 영어가 나온다 (기본 언어가 영어라서)
/// 고른 언어는 맥의 '앱별 언어'와 같은 자리(이 앱의 AppleLanguages)에 적는다: 시스템 설정 › 일반 › 언어 및 지역 › 응용 프로그램에서 바꾼 것과 늘 같다.
/// macOS가 앱을 켤 때 읽으므로 다시 시작해야 바뀐다 (편집·윈도우 같은 기본 메뉴와 시스템 알림창까지 한꺼번에)
enum Language: String, CaseIterable, Identifiable, Sendable {
    case ko, en, ja

    var id: String { rawValue }

    /// 언어 이름은 늘 그 언어로
    var name: String {
        switch self {
        case .ko: "한국어"
        case .en: "English"
        case .ja: "日本語"
        }
    }

    /// 날짜·시각을 적는 방식 (기기의 24시간제 설정과 상관없이 같은 글자: 웹과 같다)
    var locale: Locale {
        switch self {
        case .ko: Locale(identifier: "ko_KR")
        case .en: Locale(identifier: "en_US")
        case .ja: Locale(identifier: "ja_JP")
        }
    }

    /// 지금 화면에 쓰는 언어 (켤 때 정해진다)
    static let current = Bundle.main.preferredLocalizations.lazy.compactMap(Language.init).first ?? .en

    /// 설정에서 고른 언어. nil = 기기 언어 따르기
    @MainActor static var chosen: Language? {
        get { preferred(kCFPreferencesCurrentApplication).flatMap(match) }
        set {
            // 자동 점검에선 설치본과 같은 설정을 쓸 수 있으니 적지 않는다 (SoundStore와 같은 규칙)
            guard !E2E.enabled else { return }
            if let newValue {
                UserDefaults.standard.set([newValue.rawValue], forKey: key)
            } else {
                UserDefaults.standard.removeObject(forKey: key)
            }
        }
    }

    /// 다시 켜면 쓸 언어. 기기 언어가 셋 중에 없으면 영어
    @MainActor static var upcoming: Language { chosen ?? preferred(kCFPreferencesAnyApplication).flatMap(match) ?? .en }

    private static let key = "AppleLanguages"

    /// 앱 것과 기기 것을 따로 읽는다 (UserDefaults는 앱에 없으면 기기 것을 준다)
    private static func preferred(_ domain: CFString) -> [String]? {
        CFPreferencesCopyValue(key as CFString, domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost) as? [String]
    }

    /// 선호 순서대로 보아 처음으로 지원하는 언어 ("ja-JP" → ja)
    private static func match(_ languages: [String]) -> Language? {
        languages.lazy.compactMap { Locale.Language(identifier: $0).languageCode.flatMap { Language(rawValue: $0.identifier) } }.first
    }
}
