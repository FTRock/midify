/** 오프라인 저장을 켜고 끄는 동작 (화면에서 부른다). 실제로 받는 건 sync.ts */
import { askConfirm, toast } from '../ui.ts'
import { offline } from '../net.ts'
import { clearAll, isSaved, lite, offlineData, playlistPinned, singlePinned, type TrackLite, update, wanted } from './store.ts'
import { askPersist, kick, stopTelling, tellWhenSaved } from './sync.ts'
import { tr } from '../i18n.ts'

const started = () => {
  askPersist()
  if (offline()) toast(tr('offline.later'))
}

/** 한 곡 저장 켜기/끄기 */
export function toggleSaveTrack(t: TrackLite) {
  if (singlePinned(t.itunesId)) {
    update((d) => void (d.singles = d.singles.filter((x) => x.itunesId !== t.itunesId)))
    stopTelling(t.itunesId)
    kick()
    // 좋아요·플레이리스트로도 저장된 곡이면 남는다
    toast(wanted().has(t.itunesId) ? tr('offline.keptByList') : tr('offline.unsaved'))
    return
  }
  update((d) => {
    d.singles.push(lite(t))
    delete d.failed[t.itunesId] // 전에 못 받은 곡이어도 직접 눌렀으면 지금 다시 해 본다
  })
  started()
  // 받는 데 시간이 걸린다: 지금은 시작했다고만, 다 받으면 (또는 못 받으면) sync.ts가 알린다
  const saved = isSaved(t.itunesId)
  if (!saved) tellWhenSaved(t.itunesId, t.title)
  kick()
  if (!offline()) toast(saved ? tr('offline.already') : tr('offline.savingTrack', t.title))
}

/** 좋아요한 곡 전체 저장 켜기/끄기 */
export function setSaveLikes(on: boolean) {
  update((d) => {
    d.likes = on
    if (!on) delete d.lists.likes
  })
  if (on) started()
  kick({ lists: true })
  if (!offline()) toast(on ? tr('offline.likesOn') : tr('offline.likesOff'))
}

/** 플레이리스트 저장 켜기/끄기. items: 화면에 이미 있는 곡 (바로 받기 시작하게) */
export function setSavePlaylist(pl: { id: number; name: string; artwork?: string[] }, on: boolean, items?: TrackLite[]) {
  update((d) => {
    if (on) {
      if (!d.playlists.includes(pl.id)) d.playlists.push(pl.id)
      if (items) d.lists[`p${pl.id}`] = { name: pl.name, items: items.map(lite), artwork: pl.artwork, at: Date.now() }
    } else {
      d.playlists = d.playlists.filter((p) => p !== pl.id)
      delete d.lists[`p${pl.id}`]
    }
  })
  if (on) started()
  kick({ lists: true })
  if (!offline()) toast(on ? tr('offline.listOn', pl.name) : tr('offline.listOff', pl.name))
}

/** 목록 안에서 받아 둔 곡 수 (반응형) */
export function savedCount(items: { itunesId: number }[]) {
  let n = 0
  for (const t of items) if (offlineData.tracks[t.itunesId]) n++
  return n
}

export { isSaved, playlistPinned }

export async function confirmClearAll() {
  const ok = await askConfirm({
    title: tr('offline.clearTitle'),
    body: tr('offline.clearBody'),
    confirm: tr('common.clearAll'),
    danger: true,
  })
  if (!ok) return
  await clearAll()
  toast(tr('offline.cleared'))
}
