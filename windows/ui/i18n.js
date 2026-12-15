// 앱에 든 화면(연결 중 · 미니 플레이어 · 오버레이)의 언어와 문구. 트레이 메뉴·업데이트 오류의 문구는 src-tauri/src/i18n.rs에 있다.
// - 언어는 앱이 정한다: 켤 때는 __MIDIFY_DESKTOP__.lang(연결 중 화면)이나 mini_ready의 lang, 그 뒤엔 웹이 보내는 상태('now')의 lang
// - 늘 같은 글자는 HTML에 키만 적는다: data-i18n(글자) · data-i18n-label(aria-label) · data-i18n-title(title)
//   상태에 따라 바뀌는 글자는 각 화면의 js가 I18N.t('키')로 쓴다 → I18N.set이 true를 돌려주면 다시 그린다
// - 빠진 언어·안 쓰는 키는 dev/i18n.test.js가 잡는다 (cd windows && bun run test)
;(function () {
  var s = function (ko, en, ja) {
    return { ko: ko, en: en, ja: ja }
  }
  var TEXT = {
    // ---- 연결 중 (index.html)
    'load.connecting': s('연결하는 중…', 'Connecting…', '接続中…'),
    'load.noServer': s('서버에 연결할 수 없어요. 잠시 후 다시 해 볼게요', "Can't reach the server. Trying again in a moment", 'サーバーに接続できません。しばらくしてから再試行します'),
    'load.offline': s('인터넷에 연결되어 있지 않아요', "You're not connected to the internet", 'インターネットに接続されていません'),
    'load.noAddress': s('서버 주소가 없어요', 'No server address is set', 'サーバーのアドレスがありません'),
    'load.retry': s('다시 시도', 'Try again', 'もう一度試す'),
    'load.saved': s('저장한 곡으로 열기', 'Open with saved songs', '保存した曲で開く'),

    // ---- 재생 (미니 플레이어 · 오버레이)
    'play.play': s('재생', 'Play', '再生'),
    'play.pause': s('일시정지', 'Pause', '一時停止'),
    'play.prev': s('이전 곡', 'Previous', '前の曲'),
    'play.next': s('다음 곡', 'Next', '次の曲'),
    'play.position': s('재생 위치', 'Playback position', '再生位置'),
    'play.preparing': s('곡을 준비하는 중', 'Getting the song ready', '曲を準備中'),
    'play.nothing': s('재생 중인 곡 없음', 'Nothing is playing', '再生中の曲はありません'),
    'play.shuffle': s('셔플', 'Shuffle', 'シャッフル'),
    'play.shuffleOff': s('셔플 끄기 (원래 순서로)', 'Turn off shuffle (back to the original order)', 'シャッフルをオフ (元の順番に戻す)'),
    'play.repeat': s('반복', 'Repeat', 'リピート'),
    'play.repeatAllOn': s('전체 반복 중', 'Repeat all is on', '全曲リピート中'),
    'play.repeatOneOn': s('한 곡 반복 중', 'Repeat one is on', '1曲リピート中'),
    'track.like': s('좋아요', 'Like', 'お気に入り'),
    'track.unlike': s('좋아요 취소', 'Unlike', 'お気に入り解除'),
    'status.pending': s('대기 중', 'Waiting', '待機中'),
    'status.matching': s('음원 찾는 중', 'Finding audio', '音源を検索中'),
    'status.downloading': s('받는 중', 'Downloading', 'ダウンロード中'),
    'status.processing': s('변환 중', 'Converting', '変換中'),
    'status.failed': s('못 가져옴', "Couldn't get it", '取得できませんでした'),

    // ---- 미니 플레이어 (mini.html)
    'mini.hint': s(
      '창을 닫아도 음악은 계속 나와요. 트레이 아이콘을 누르면 여기가 열리고, 끄려면 아래 ‘종료’를 누르세요.',
      'Music keeps playing after you close the window. Click the tray icon to open this player, and click “Quit” below to stop.',
      'ウィンドウを閉じても音楽は続きます。トレイアイコンを押すとここが開きます。終了するには下の「終了」を押してください。',
    ),
    'mini.closeHint': s('알림 닫기', 'Dismiss', 'お知らせを閉じる'),
    'mini.pick': s('창을 열어 곡을 골라 보세요', 'Open the window and pick a song', 'ウィンドウで曲を選んでください'),
    'mini.open': s('창 열기', 'Open window', 'ウィンドウを開く'),
    'mini.quit': s('종료', 'Quit', '終了'),
    'queue.title': s('재생 목록', 'Queue', 'キュー'),
    'queue.empty': s('큐가 비어 있어요 — 창에서 곡을 골라보세요', 'Your queue is empty — pick a song in the window', 'キューは空です — ウィンドウで曲を選んでください'),
    'queue.notReady': s('창을 열어 로그인하거나 곡을 골라보세요', 'Open the window to sign in or pick a song', 'ウィンドウを開いて、ログインするか曲を選んでください'),
    'queue.refetch': s('다시 가져오기', 'Fetch again', 'もう一度取得'),
    'queue.playThis': s('이 곡 재생', 'Play this song', 'この曲を再生'),
    'update.ready': s('새 버전 v{version} 준비됨', 'v{version} is ready', 'v{version} の準備ができました'),
    'update.restart': s('다시 시작해 업데이트', 'Restart to update', '再起動して更新'),
    'update.manual': s('새 버전 v{version}', 'New version v{version}', '新しいバージョン v{version}'),
    'update.download': s('설치 파일 받기', 'Download installer', 'ダウンロード'),
    'update.downloading': s('새 버전 받는 중 {percent}%', 'Downloading the new version {percent}%', '新しいバージョンをダウンロード中 {percent}%'),
    'update.installing': s('설치하는 중…', 'Installing…', 'インストール中…'),
    'update.failed': s('업데이트하지 못했어요', "Couldn't update", 'アップデートできませんでした'),
    'update.checkAgain': s('다시 확인', 'Check again', 'もう一度確認'),

    // ---- 화면 위 오버레이 (island.html)
    'island.open': s('midify 열기', 'Open midify', 'midifyを開く'),
    'island.nowPlaying': s('지금 재생', 'Now playing', '再生中'),
    'island.steps': s('곡을 준비하는 단계', 'Steps to get the song ready', '曲を準備する手順'),
    'island.finding': s('찾는 중', 'Finding', '検索中'),
  }

  /** 'ko' · 'ko-KR' → 셋 중 하나 (아니면 null) */
  function parse(v) {
    var base = typeof v === 'string' ? v.toLowerCase().split(/[-_]/)[0] : ''
    return base === 'ko' || base === 'en' || base === 'ja' ? base : null
  }

  /** 앱이 알려 주기 전까지만 쓰는 언어 */
  function first() {
    var langs = navigator.languages || []
    for (var i = 0; i < langs.length; i++) if (parse(langs[i])) return parse(langs[i])
    return 'en'
  }

  var lang = parse((window.__MIDIFY_DESKTOP__ || {}).lang) || first()

  /** 지금 언어의 문구. 값은 {이름} 자리에: t('update.ready', { version: '0.2.2' }) */
  function t(key, values) {
    return TEXT[key][lang].replace(/\{(\w+)\}/g, function (slot, name) {
      return values && name in values ? String(values[name]) : slot
    })
  }

  /** HTML에 키로 적어 둔 글자들 + <html lang> (화면 읽기 발음, 한자 글꼴 모양) */
  function apply() {
    document.documentElement.lang = lang
    document.querySelectorAll('[data-i18n]').forEach(function (e) {
      e.textContent = t(e.getAttribute('data-i18n'))
    })
    document.querySelectorAll('[data-i18n-label]').forEach(function (e) {
      e.setAttribute('aria-label', t(e.getAttribute('data-i18n-label')))
    })
    document.querySelectorAll('[data-i18n-title]').forEach(function (e) {
      e.title = t(e.getAttribute('data-i18n-title'))
    })
  }

  window.I18N = {
    TEXT: TEXT,
    t: t,
    lang: function () {
      return lang
    },
    /** 언어 바꾸기. 예전 웹처럼 값이 없거나 모르는 언어면 쓰던 대로. 바뀌었으면 true (→ 상태 글자를 다시 그린다) */
    set: function (v) {
      var next = parse(v)
      if (!next || next === lang) return false
      lang = next
      apply()
      return true
    },
  }
  apply()
})()
