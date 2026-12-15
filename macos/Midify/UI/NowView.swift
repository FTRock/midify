import SwiftUI

/// 크게 보기: 흐린 아트 배경 + 아트·조작(왼쪽) + 큰 가사(오른쪽)
struct NowView: View {
    @Environment(AppStore.self) private var store
    /// 지금 보이는 아트. 곡이 바뀌면 새 그림을 다 받은 뒤에 바꾼다 (받는 동안 빈칸이 번쩍이지 않게)
    @State private var shown: ShownArt?
    @State private var tracker = TurnTracker()

    var body: some View {
        let item = store.engine.currentItem
        let dir = tracker.update(store.engine)
        let art = shown ?? ShownArt(item, dir: dir)
        ZStack {
            Theme.bg
            if item != nil {
                TurnStack(id: art.key, value: art, dir: art.dir, shape: .cover) { a, _ in
                    Artwork(a.url, size: a.size, radius: 0)
                        .scaleEffect(1.25)
                        .blur(radius: 60)
                        .saturation(1.5)
                }
                .opacity(0.45)
            }
            LinearGradient(stops: [.init(color: .black.opacity(0.3), location: 0), .init(color: .black.opacity(0.5), location: 0.5), .init(color: .black.opacity(0.85), location: 1)],
                           startPoint: .top, endPoint: .bottom)

            VStack(spacing: 0) {
                HStack {
                    IconButton(systemName: "chevron.down", size: 40, icon: 20, tint: Theme.fg.opacity(0.8), help: "닫기") { store.showNow = false }
                    Spacer()
                    Text("지금 재생 중").font(.pd(12, .semibold)).tracking(0.3).foregroundStyle(Theme.fg.opacity(0.7))
                    Spacer()
                    if let item {
                        Menu { TrackMenuItems(track: item.track) } label: {
                            Image(systemName: "ellipsis").font(.system(size: 18, weight: .semibold)).foregroundStyle(Theme.fg.opacity(0.8)).frame(width: 40, height: 40)
                        }
                        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                        .help("더 보기")
                        .accessibilityLabel("더 보기")
                    } else {
                        Color.clear.frame(width: 40, height: 40)
                    }
                }
                .padding(.horizontal, 32).padding(.top, 52).padding(.bottom, 12) // 52: 창 맨 위 도구 막대(신호등·뒤로) 아래

                if let item {
                    HStack(alignment: .center, spacing: 56) {
                        VStack(alignment: .leading, spacing: 24) {
                            TurnStack(id: art.key, value: art, dir: art.dir, shape: .art) { a, _ in
                                Artwork(a.url, size: a.size, radius: 16)
                                    .aspectRatio(1, contentMode: .fit)
                                    .frame(maxWidth: 460)
                                    .shadow(color: .black.opacity(0.6), radius: 30, y: 16)
                            }
                            HStack(spacing: 12) {
                                TurnStack(id: item.trackId, value: item, dir: dir, shape: .text) { it, live in
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(it.title).font(.pd(24, .bold)).tracking(-0.3).lineLimit(1).accessibilityIdentifier("now-title")
                                        Subline(size: 16, linked: true, leaving: live ? nil : it)
                                    }
                                }
                                Spacer(minLength: 0)
                                LikeButton(itunesId: item.itunesId, size: 40, icon: 22)
                            }
                            Scrubber(big: true)
                            Transport(big: true).frame(maxWidth: .infinity)
                            if let err = store.engine.errorText {
                                Text(err).font(.pd(13)).foregroundStyle(Theme.danger).frame(maxWidth: .infinity)
                            }
                        }
                        .frame(maxWidth: 460)

                        LyricsView(big: true)
                            .frame(maxHeight: .infinity)
                            .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.15), .init(color: .black, location: 0.85), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
                                .padding(.horizontal, -TurnShape.text.dist)) // 넘어가며 옆으로 나간 글자가 세로로 잘리지 않게
                    }
                    .padding(.horizontal, 48).padding(.bottom, 32)
                    .frame(maxWidth: 1180)
                } else {
                    Spacer()
                    Text("재생 중인 곡이 없어요").foregroundStyle(Theme.dim)
                    Spacer()
                }
            }
        }
        .clipped()
        .contentShape(Rectangle())
        .onExitCommand { store.showNow = false }
        .accessibilityIdentifier("now-page")
        .task(id: item?.trackId) { await bring(item, dir: dir) }
        .task(id: store.engine.nextItem?.trackId) { await warm(store.engine.nextItem) }
    }

    /// 새 곡의 아트를 다 받으면 넘긴다. 느린 망이면 하단 막대가 받아 둔 작은 그림으로 먼저, 그것도 없으면 자리표시로 (웹 Artwork.tsx와 같은 순서)
    private func bring(_ item: QueueItem?, dir: Int) async {
        guard shown != nil, shown?.key != item?.trackId, let item, let full = artworkURL(item.artworkUrl, size: ShownArt.full) else {
            shown = ShownArt(item, dir: dir)
            return
        }
        let load = Task { await ImageLoader.shared.load(full) != nil }
        var size = ShownArt.full
        if !(await within(0.9) { await load.value }), let small = artworkURL(item.artworkUrl, size: ShownArt.small),
           await within(0.9, { await ImageLoader.shared.load(small) != nil }), ImageLoader.shared.cached(full) == nil {
            size = ShownArt.small
        }
        guard !Task.isCancelled else { return } // 그새 또 넘겼다
        shown = ShownArt(item, size: size, dir: dir)
        guard size != ShownArt.full, await load.value, !Task.isCancelled else { return }
        shown?.size = ShownArt.full
    }

    /// 다음 곡의 아트와 가사를 미리: 곡이 바뀌는 순간 이미 와 있어 한꺼번에 넘어간다
    private func warm(_ next: QueueItem?) async {
        guard let next else { return }
        if let url = artworkURL(next.artworkUrl, size: ShownArt.full) { _ = await ImageLoader.shared.load(url) }
        guard !Task.isCancelled else { return }
        _ = await LyricsPane.load(next.trackId)
    }

    /// 정한 시간 안에 되면 그 결과, 아니면 false (일은 뒤에서 마저 한다)
    private func within(_ seconds: Double, _ work: @escaping @MainActor () async -> Bool) async -> Bool {
        await withCheckedContinuation { done in
            var answered = false
            func answer(_ v: Bool) {
                guard !answered else { return }
                answered = true
                done.resume(returning: v)
            }
            Task { @MainActor in answer(await work()) }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                answer(false)
            }
        }
    }
}

/// 크게 보기에 떠 있는 아트 한 장
private struct ShownArt {
    static let full = 1000
    static let small = 200
    let key: Int
    let url: String?
    var size = ShownArt.full
    var dir = 1

    init(_ item: QueueItem?, size: Int = ShownArt.full, dir: Int) {
        key = item?.trackId ?? -1
        url = item?.artworkUrl
        self.size = size
        self.dir = dir
    }
}

// MARK: - 곡 넘기기

/// 곡이 넘어가는 방향: 1 = 다음 곡 (왼쪽으로 나가고 오른쪽에서 들어온다), -1 = 이전 곡. 큐 안의 자리로 판단한다 (웹 lib/turn.ts와 같은 규칙)
/// 화면을 그리는 중에 부른다: 같은 곡이면 그대로 둔다
@MainActor
final class TurnTracker {
    private var id: Int?
    private var at = -1
    private var dir = 1

    func update(_ e: PlayerEngine) -> Int {
        let next = e.currentItem?.trackId
        let to = e.currentIndex
        if next != id {
            let items = e.latest?.items ?? []
            // 그새 큐가 바뀌어 앞 곡의 자리가 밀렸을 수 있다
            let from = items[safe: at]?.trackId == id ? at : items.firstIndex { $0.trackId == id } ?? -1
            dir = Self.turn(from: from, to: to, count: items.count, loop: e.repeatMode == .all)
            id = next
        }
        at = to
        return dir
    }

    static func turn(from: Int, to: Int, count: Int, loop: Bool) -> Int {
        if from < 0 || to < 0 { return 1 } // 다른 큐를 새로 틂: 앞으로
        if loop, from == count - 1, to == 0 { return 1 }
        return to < from ? -1 : 1
    }
}

/// 넘어가는 모양 (웹 lib/motion.ts의 TurnShape와 같은 값)
enum TurnShape {
    /// 큰 아트: 아트째로 옆으로 넘어간다
    case art
    /// 글자: 짧게 움직이고, 옛 글자가 거의 사라진 뒤 새 글자가 또렷해진다 (반투명한 두 글이 겹쳐 지저분해 보이지 않게)
    case text
    /// 배경: 제자리에서 새것이 옛것을 덮으며 또렷해진다 (옛것은 다 덮일 때까지 그대로: 도중에 어두워지지 않게)
    case cover

    var dist: CGFloat {
        switch self {
        case .art: 190
        case .text: 44
        case .cover: 0
        }
    }
    var scale: CGFloat { self == .art ? 0.9 : 1 }
    /// 연달아 넘기는 중(rushed)이면 기다림 없이 바로: 누르는 동안 제목이 안 보이지 않게
    func fadeIn(rushed: Bool) -> Animation {
        switch self {
        case .cover: Motion.move(0.6)
        case _ where rushed: .easeOut(duration: 0.12)
        case .art: Motion.enter(0.34).delay(0.04)
        case .text: .easeOut(duration: 0.28).delay(0.11)
        }
    }
    var fadeOut: Animation { self == .text ? .linear(duration: 0.14) : Motion.move(0.26) }
    static let slide = Animation.spring(response: 0.44, dampingFraction: 0.9)
}

/// 곡(id)이 바뀌면 옛 모습은 미는 쪽으로 빠지며 사라지고 새 모습은 반대쪽에서 들어온다. 같은 곡이면 내용만 그대로 따라 바뀐다.
/// 연달아 넘기면 들어오던 것이 그 자리에서 이어서 나간다. 움직임 줄이기면 바로 바꾼다
struct TurnStack<Value, Content: View>: View {
    private struct Layer: Identifiable {
        let id: Int
        let key: Int
        let value: Value
        /// 들어온 방향 (nil = 처음부터 제자리)
        var from: Int?
        var rushed = false
        /// 나가는 중이면 그 방향
        var leaving: Int?
    }
    /// 층마다 마지막으로 그린 내용: 나가는 동안 그 모습 그대로 (그리는 중에 적어도 다시 그리게 하지 않는 보관함)
    private final class Kept {
        var values: [Int: Value] = [:]
        func keep(_ id: Int, _ v: Value) -> Value {
            values[id] = v
            return v
        }
    }

    let id: Int
    let value: Value
    let dir: Int
    let shape: TurnShape
    /// (내용, 지금 곡인지)
    let content: (Value, Bool) -> Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var layers: [Layer]
    @State private var kept = Kept()
    @State private var serial = 0
    @State private var turnedAt = Date.distantPast

    init(id: Int, value: Value, dir: Int, shape: TurnShape, @ViewBuilder content: @escaping (Value, Bool) -> Content) {
        self.id = id
        self.value = value
        self.dir = dir
        self.shape = shape
        self.content = content
        _layers = State(initialValue: [Layer(id: 0, key: id, value: value)])
    }

    var body: some View {
        ZStack(alignment: shape == .text ? .topLeading : .center) {
            ForEach(layers) { l in
                let live = l.leaving == nil && l.key == id
                TurnLayer(from: l.from, rushed: l.rushed, leaving: l.leaving, shape: shape) {
                    content(live ? kept.keep(l.id, value) : kept.values[l.id] ?? l.value, live)
                }
                .allowsHitTesting(live)
                .accessibilityHidden(!live)
            }
        }
        .onChange(of: id) { _, next in turn(to: next) }
    }

    private func turn(to next: Int) {
        serial += 1
        if reduceMotion {
            layers = [Layer(id: serial, key: next, value: value)]
            kept.values = [:]
            return
        }
        let now = Date()
        let rushed = now.timeIntervalSince(turnedAt) < 0.35
        turnedAt = now
        for i in layers.indices where layers[i].leaving == nil {
            layers[i].leaving = dir
            let gone = layers[i].id
            Task {
                try? await Task.sleep(for: .seconds(0.7))
                layers.removeAll { $0.id == gone }
                kept.values[gone] = nil
            }
        }
        layers.append(Layer(id: serial, key: next, value: value, from: dir, rushed: rushed))
    }
}

private struct TurnLayer<Content: View>: View {
    let from: Int?
    let rushed: Bool
    let leaving: Int?
    let shape: TurnShape
    let content: Content
    /// 제자리에서 얼마나 떨어져 있나 (-1 왼쪽 · 0 제자리 · 1 오른쪽)
    @State private var away: CGFloat
    @State private var opacity: Double

    init(from: Int?, rushed: Bool, leaving: Int?, shape: TurnShape, @ViewBuilder content: () -> Content) {
        self.from = from
        self.rushed = rushed
        self.leaving = leaving
        self.shape = shape
        self.content = content()
        _away = State(initialValue: CGFloat(from ?? 0))
        _opacity = State(initialValue: from == nil ? 1 : 0)
    }

    var body: some View {
        content
            .scaleEffect(1 - (1 - shape.scale) * abs(away))
            .offset(x: away * shape.dist)
            .opacity(opacity)
            .onAppear {
                guard from != nil, leaving == nil else { return }
                withAnimation(TurnShape.slide) { away = 0 }
                withAnimation(shape.fadeIn(rushed: rushed)) { opacity = 1 }
            }
            .onChange(of: leaving) { _, dir in
                guard let dir, shape != .cover else { return }
                withAnimation(TurnShape.slide) { away = CGFloat(-dir) }
                withAnimation(shape.fadeOut) { opacity = 0 }
            }
    }
}
