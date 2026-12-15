import Disc3 from 'lucide-solid/icons/disc-3'
import { batch, createEffect, createSignal, For, on, onMount, Show } from 'solid-js'
import { EASE, fadeAway, markArtLoaded, play, revealOnLoad, swapMotion, type Turn, turnIn, turnOut } from '../lib/motion.ts'
import { offline } from '../lib/net.ts'
import { turn } from '../lib/turn.ts'

/** YouTube 곡의 아트 = 영상 썸네일 (서버 sources/youtube-song.ts). 작은 자리엔 320x180(mqdefault)이면 충분 */
const YT_THUMB = /^(https:\/\/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/)[a-z0-9_]+\.jpg$/

/** 앨범 아트. 이미지가 없거나 실패하면 차분한 자리표시 */
/**
 * iTunes CDN은 경로의 크기만 바꾸면 작은 이미지를 준다 → 목록에선 작게.
 * 오프라인이면 원래 주소 그대로: 저장한 곡의 아트는 그 주소로 받아 뒀다 (lib/offline/sync.ts, 서비스 워커가 캐시에서 준다)
 */
export const artUrl = (u: string, size?: number) =>
  !size || offline() ? u : YT_THUMB.test(u) ? (size <= 200 ? u.replace(YT_THUMB, '$1mqdefault.jpg') : u) : u.replace(/\/\d+x\d+bb\.jpg$/, `/${size}x${size}bb.jpg`)

const warmed = new Set<string>()
/** 곧 보일 아트를 미리 받아 둔다 (옆 탭 미리 받기: 넘어갔을 때 그림이 뒤늦게 뜨지 않게) */
export function warmArt(urls: (string | null | undefined)[], size: number) {
  for (const u of urls) {
    if (!u) continue
    const src = artUrl(u, size)
    if (warmed.has(src)) continue
    warmed.add(src)
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => markArtLoaded(img.src) // 화면에 붙을 때 흐렸다 드러내지 않게 (lib/motion.ts revealOnLoad)
    img.src = src
  }
}

/** 크게 보기의 큰 아트가 곡이 넘어갈 때 움직이는 모양 (거리는 아트 너비의 몇 배). 손으로 밀어 넘길 때(gestures.ts swipe)와 닮게 */
const ART_TURN = { part: 0.42, scale: 0.9 }
/** 새 그림을 이만큼 기다리고, 그래도 안 오면 작은 그림으로, 그것도 안 오면 자리표시로 넘긴다 (ms) */
const ART_WAIT = 900
const ART_WAIT_SMALL = 900

/** 그림을 받아 풀어 둔다. 못 받으면 null */
const ready = (src: string) => {
  const pre = new Image()
  pre.decoding = 'async'
  pre.src = src
  return pre.decode().then(
    () => (markArtLoaded(pre.src), src),
    () => null,
  )
}
const later = (ms: number) => new Promise<'late'>((r) => setTimeout(r, ms, 'late'))

/**
 * fade: 그림이 바뀌면(곡이 바뀜) 새 그림을 다 받아 풀어 둔 뒤 옛 그림 한 장을 위에 겹쳐 투명하게 한다.
 * 움직이는 건 그 한 장의 opacity뿐이고 새 그림은 밑에 이미 다 그려져 있다 (둘 다 반투명해지는 순간 어두워지지 않게)
 * turn(크게 보기): 곡이 넘어갈 땐 겹치는 대신 아트째로 넘어간다. 다음 곡이면 왼쪽으로 나가고 오른쪽에서 들어온다 (lib/turn.ts).
 * 같은 앨범이라 그림이 같아도 곡이 바뀌면 넘어간다
 */
export function Artwork(p: { url: string | null | undefined; class?: string; rounded?: string; size?: number; fade?: boolean; turn?: boolean }) {
  const [failed, setFailed] = createSignal(false)
  const want = () => {
    const u = p.url
    if (!u) return null
    return artUrl(u, p.size)
  }
  const [shown, setShown] = createSignal(want())
  let box: HTMLDivElement | undefined
  let img: HTMLImageElement | undefined
  let seq = 0

  const set = (next: string | null) =>
    batch(() => {
      setFailed(false)
      setShown(next)
    })

  /** 제자리에서 겹쳐 바꾼다 */
  const fadeTo = (next: string | null) => {
    const cur = img
    const move = box && swapMotion() && !box.closest('[data-swiping]')
    const over = move && cur?.isConnected && cur.complete && cur.naturalWidth > 0
    if (over) {
      box!.querySelector('[data-art-ghost]')?.remove()
      const g = cur.cloneNode() as HTMLImageElement
      g.dataset.artGhost = ''
      g.removeAttribute('loading')
      g.removeAttribute('decoding') // 이미 풀어 둔 옛 그림: 한 프레임도 늦지 않게 바로 그린다
      g.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none'
      box!.appendChild(g)
      fadeAway(g, { opacity: [1, 0] }, { duration: 0.45, easing: EASE.move })
    }
    set(next)
    if (move && !over && next) play(img, { opacity: [0, 1] }) // 자리표시에서 그림으로
  }
  /** 아트째로 넘긴다 */
  const turnTo = (next: string | null, dir: Turn) => {
    if (!box) return set(next)
    const shape = { dist: box.offsetWidth * ART_TURN.part, scale: ART_TURN.scale }
    const moved = turnOut(box, dir, shape)
    set(next)
    if (moved) turnIn(box, dir, shape)
  }

  createEffect(
    on(
      () => [want(), p.turn ? turn() : null] as const,
      ([next, t], prev) => {
        const n = ++seq
        if (!p.fade) return set(next)
        // 곡이 넘어간 것인지: 같은 곡인데 주소만 바뀌었으면(오프라인 전환) 제자리에서
        const moved = t && t.id !== prev?.[1]?.id ? t.dir : null
        const go = (u: string | null) => (moved ? turnTo(u, moved) : fadeTo(u))
        if (!next || next === shown()) return go(next) // 새 곡엔 아트가 없거나, 같은 앨범이라 이미 떠 있는 그림
        if (document.hidden) return set(next) // 잠금 화면: 기다릴 것 없이 바로 (가려진 동안엔 그림 풀기가 멈추기도 한다)
        void (async () => {
          const full = ready(next)
          let got = await Promise.race([full, later(ART_WAIT)])
          if (got === 'late' && n === seq) {
            // 느린 망: 옛 곡 아트가 오래 남지 않게 작은 그림이라도 먼저 (미니 플레이어가 받아 둔 크기)
            const small = p.url && p.size && p.size > 200 ? artUrl(p.url, 120) : null
            const some = small ? Promise.race([full, ready(small).then((u) => u ?? full)]) : full
            got = await Promise.race([some, later(ART_WAIT_SMALL)])
          }
          if (n !== seq) return
          if (document.hidden) return set(next) // 기다리는 사이 화면이 꺼졌다
          // 못 받았으면(null) 그대로 걸어 본다: 정말 없으면 img의 onError가 자리표시로
          if (got === next || got === null) return go(next)
          go(got === 'late' ? null : got)
          const u = await full
          if (n === seq && u) fadeTo(u)
        })()
      },
      { defer: true },
    ),
  )

  return (
    <div ref={box} class={`relative shrink-0 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
      <Show
        when={shown() && !failed()}
        fallback={
          <div class="flex size-full items-center justify-center text-faint">
            <Disc3 class="size-1/2 max-h-10 max-w-10" stroke-width={1.5} />
          </div>
        }
      >
        <img
          ref={(el) => {
            img = el
            revealOnLoad(el)
          }}
          src={shown()!}
          alt=""
          class="size-full object-cover"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      </Show>
    </div>
  )
}

/** 플레이리스트 커버: 아트워크 4개 모자이크 (1~3개면 첫 장) */
export function Mosaic(p: { urls: string[]; class?: string; rounded?: string }) {
  return (
    <Show when={p.urls.length >= 4} fallback={<Artwork url={p.urls[0]} class={p.class} rounded={p.rounded} />}>
      <div class={`grid shrink-0 grid-cols-2 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
        <For each={p.urls.slice(0, 4)}>{(u) => <img ref={revealOnLoad} src={offline() ? u : u.replace(/\/\d+x\d+bb\.jpg$/, '/300x300bb.jpg')} alt="" class="size-full object-cover" loading="lazy" decoding="async" />}</For>
      </div>
    </Show>
  )
}

/**
 * 흐린 앨범 아트 배경 (크게 보기). 작은 아트를 48px 캔버스에 한 번 흐리게 그려 두고 CSS로 늘린다 (늘리면 저절로 부드럽게 번진다).
 * 화면 가득한 큰 아트에 CSS blur를 걸면 폰에선 시트가 움직이는 매 프레임 다시 흐리게 계산해 끊겼다 (2026-12)
 */
const BLUR_PX = 48
const blurred = new Map<string, HTMLCanvasElement>()

function blurredOf(url: string, done: (c: HTMLCanvasElement) => void) {
  const hit = blurred.get(url)
  if (hit) return done(hit)
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    // 가운데 정사각형만 (YouTube 썸네일은 16:9)
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    const sx = (img.naturalWidth - side) / 2
    const sy = (img.naturalHeight - side) / 2
    // 반씩 줄여 가며 평균을 내 8px까지 (한 번에 줄이면 몇 점만 집어 와 자글거린다). 캔버스 blur 필터는 쓰지 않는다:
    // iOS 시뮬레이터의 Safari에선 filter 속성을 받아 주고도 흐려지지 않아 줄무늬가 남았다 (지원 여부를 믿을 수 없다)
    let size = 128
    let cur = document.createElement('canvas')
    cur.width = cur.height = size
    cur.getContext('2d')?.drawImage(img, sx, sy, side, side, 0, 0, size, size)
    while (size > 8) {
      size /= 2
      const next = document.createElement('canvas')
      next.width = next.height = size
      next.getContext('2d')?.drawImage(cur, 0, 0, size, size)
      cur = next
    }
    // 8px → 48px로 늘리면 부드럽게 번진다 (화면에선 CSS가 한 번 더 늘린다).
    // 색은 예전(CSS blur + saturate)처럼 조금 짙고 밝게: 필터가 되는 브라우저만, 안 되면 그대로
    const c = document.createElement('canvas')
    c.width = c.height = BLUR_PX
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.filter = 'saturate(1.6) brightness(1.2)'
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(cur, 0, 0, BLUR_PX, BLUR_PX)
    if (blurred.size >= 8) blurred.delete(blurred.keys().next().value!)
    blurred.set(url, c)
    done(c)
  }
  img.src = artUrl(url, 120) // 미니 플레이어가 이미 받아 둔 크기
}

/** 곡이 바뀌면 미리 만들어 둔다: 크게 보기를 열 때 배경이 늦게 뜨지 않게 */
export function warmBlurredArt(url: string | null | undefined) {
  if (url) blurredOf(url, () => {})
}

/**
 * 두 장을 겹쳐 쓴다: 아래 장은 지금 보이는 배경, 위 장은 새 곡의 배경이 또렷해지는 동안만 (opacity만). 다 또렷해지면 아래 장에 옮겨 그린다.
 * 또렷해지는 중에 또 바뀌면 그때 보이던 섞인 모습을 아래 장에 굳히고 이어 간다 (연달아 넘겨도 어두워졌다 밝아지지 않게). class는 감싸는 상자에
 */
export function BlurredArt(p: { url: string | null | undefined; class?: string }) {
  let base!: HTMLCanvasElement
  let top!: HTMLCanvasElement
  let empty = true
  let anim: ReturnType<typeof play> = null
  const draw = (to: HTMLCanvasElement, from: HTMLCanvasElement, alpha = 1) => {
    const ctx = to.getContext('2d')
    if (!ctx) return
    ctx.globalAlpha = alpha
    ctx.drawImage(from, 0, 0)
    ctx.globalAlpha = 1
  }
  /** 위 장에 보이는 만큼을 아래 장에 굳히고 위 장을 비운다 */
  const settle = () => {
    if (!anim) return
    const seen = Number(getComputedStyle(top).opacity)
    const a = anim
    anim = null
    draw(base, top, seen)
    a.cancel()
    top.style.opacity = '0'
  }
  onMount(() =>
    createEffect(() => {
      const u = p.url
      if (!u) return
      blurredOf(u, (src) => {
        if (p.url !== u) return
        settle()
        if (empty || !swapMotion()) {
          empty = false
          draw(base, src)
          base.style.opacity = '1'
          return
        }
        draw(top, src)
        const a = play(top, { opacity: [0, 1] }, { duration: 0.6, easing: EASE.move })
        if (!a) return draw(base, src)
        anim = a
        void a.finished.then(() => anim === a && settle(), () => {})
      })
    }),
  )
  const canvas = (ref: (el: HTMLCanvasElement) => void) => (
    <canvas ref={ref} width={BLUR_PX} height={BLUR_PX} class="absolute inset-0 size-full object-cover" style={{ opacity: 0 }} />
  )
  return (
    <div aria-hidden="true" class={p.class}>
      {canvas((el) => (base = el))}
      {canvas((el) => (top = el))}
    </div>
  )
}
