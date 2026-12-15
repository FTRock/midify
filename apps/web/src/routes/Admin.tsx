/**
 * 계정 관리 (관리자만): 친구에게 아이디·비밀번호 발급, 아이디 변경, 비밀번호 재발급, 삭제. 비밀번호는 발급할 때 한 번만 보인다.
 * 발급·재발급하면 누르기만 하면 로그인되는 1회용 링크(lib/loginLink.ts)도 같이 받아 복사할 때 넣는다
 */
import KeyRound from 'lucide-solid/icons/key-round'
import X from 'lucide-solid/icons/x'
import { createSignal, For, Show } from 'solid-js'
import { PageTitle } from '../components/Shelf.tsx'
import { api, unwrap } from '../lib/api.ts'
import { me } from '../lib/library.ts'
import { loginLinkUrl } from '../lib/loginLink.ts'
import { createQ, queryClient } from '../lib/query.ts'
import { askConfirm, toast, toastError } from '../lib/ui.ts'
import { locale, tr } from '../lib/i18n.ts'

/** loginToken: 1회용 로그인 링크 토큰 (7일). 예전 서버면 없다 */
type Issued = { username: string; password: string; isNew: boolean; loginToken?: string }
const linkOf = (i: Issued) => (i.loginToken ? loginLinkUrl(location.origin, i.loginToken) : null)

function seen(iso: string | null, devices: number) {
  if (!iso) return tr('admin.noDevice')
  const sec = (new Date(iso).getTime() - Date.now()) / 1000
  const [v, unit] =
    Math.abs(sec) < 60 ? [sec, 'second'] : Math.abs(sec) < 3600 ? [sec / 60, 'minute'] : Math.abs(sec) < 86400 ? [sec / 3600, 'hour'] : [sec / 86400, 'day']
  const when = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(Math.round(v as number), unit as Intl.RelativeTimeFormatUnit)
  return tr('admin.seen', when, devices)
}

/** 클립보드 API는 https(또는 localhost)에서만 된다 → http로 집 IP에 붙었을 땐 예전 방식으로 */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;top:0;opacity:0'
    document.body.append(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}

export function AdminPage() {
  const users = createQ(() => ({ queryKey: ['admin', 'users'], queryFn: () => unwrap(api.admin.users.get()), enabled: !!me()?.admin }))
  const [username, setUsername] = createSignal('')
  const [name, setName] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [formError, setFormError] = createSignal<string | null>(null)
  const [issued, setIssued] = createSignal<Issued | null>(null)
  const reload = () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })

  /** 아이디를 고치는 중인 계정 (한 번에 하나). 그 줄 아래에 입력칸이 열리고 안 되는 이유도 거기 보인다 */
  const [editing, setEditing] = createSignal<number | null>(null)
  const [draft, setDraft] = createSignal('')
  const [editError, setEditError] = createSignal<string | null>(null)
  const [saving, setSaving] = createSignal(false)
  const startEdit = (u: { id: number; identity: string }) => {
    setEditing(u.id)
    setDraft(u.identity)
    setEditError(null)
  }
  const cancelEdit = () => {
    setEditing(null)
    setEditError(null)
  }

  const create = async (e: Event) => {
    e.preventDefault()
    const id = username().trim().toLowerCase()
    if (!id || busy()) return
    setBusy(true)
    setFormError(null)
    try {
      const r = await unwrap(api.admin.users.post({ username: id, name: name().trim() || undefined }))
      setIssued({ username: r.user.identity, password: r.password, isNew: true, loginToken: r.loginToken })
      setUsername('')
      setName('')
      void reload()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /** 아이디 변경: 규칙·중복은 서버가 이유와 함께 거절한다. 로그인돼 있던 기기와 안 쓴 로그인 링크는 그대로 */
  const saveIdentity = async (e: Event, u: { id: number; name: string; identity: string }) => {
    e.preventDefault()
    if (saving()) return
    if (draft().trim().toLowerCase() === u.identity) return cancelEdit()
    setSaving(true)
    setEditError(null)
    try {
      const r = await unwrap(api.admin.users({ id: String(u.id) }).username.post({ username: draft() }))
      const next = r.user.identity
      setEditing(null)
      toast(tr('admin.idChanged', u.name, next))
      // 방금 발급한 카드가 이 사람이면 새 아이디로 (복사해서 보낼 때 예전 아이디가 가지 않게)
      const i = issued()
      if (i?.username === u.identity) setIssued({ ...i, username: next })
      if (u.id === me()?.id) void queryClient.invalidateQueries({ queryKey: ['me'] })
      void reload()
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const reset = async (u: { id: number; name: string; identity: string }) => {
    const ok = await askConfirm({
      title: tr('admin.resetTitle', u.name),
      body: tr('admin.resetBody'),
      confirm: tr('admin.resetConfirm'),
    })
    if (!ok) return
    try {
      const r = await unwrap(api.admin.users({ id: String(u.id) }).password.post())
      setIssued({ username: u.identity, password: r.password, isNew: false, loginToken: r.loginToken })
      void reload()
    } catch (err) {
      toastError(err)
    }
  }

  const remove = async (u: { id: number; name: string; identity: string }) => {
    const ok = await askConfirm({
      title: tr('admin.deleteTitle', u.name),
      body: tr('admin.deleteBody'),
      confirm: tr('common.delete'),
      danger: true,
    })
    if (!ok) return
    try {
      await unwrap(api.admin.users({ id: String(u.id) }).delete())
      toast(tr('admin.deleted', u.name))
      if (issued()?.username === u.identity) setIssued(null)
      void reload()
    } catch (err) {
      toastError(err)
    }
  }

  const copy = async (i: Issued) => {
    const text = tr('admin.card', { link: linkOf(i), url: location.origin, id: i.username, pw: i.password })
    if (await copyText(text)) toast(tr('common.copied'))
    else toast(tr('admin.copyFailed'), { tone: 'error' })
  }

  const input = 'h-9 rounded-lg border border-line bg-raise px-3 text-sm outline-none focus:border-accent'
  const badge = 'rounded-full px-1.5 py-0.5 text-[11px] font-semibold'

  return (
    <div class="mx-auto w-full max-w-3xl pb-10">
      <PageTitle sub={me()?.admin ? tr('admin.sub') : undefined}>
        {tr('set.admin')}
      </PageTitle>
      <Show when={me() && !me()!.admin}>
        <p class="px-4 text-sm text-faint md:px-8">{tr('admin.only')}</p>
      </Show>
      <Show when={me()?.admin}>
        <div class="flex flex-col gap-5 px-4 md:px-8">
          <Show when={issued()}>
            {(i) => (
              <div class="rounded-xl border border-[#c6ff3d]/35 bg-[#1a2010] p-4">
                <div class="flex items-center gap-2">
                  <KeyRound class="size-4 text-[#c6ff3d]" />
                  <div class="flex-1 font-semibold">{i().isNew ? tr('admin.created') : tr('admin.reset')}</div>
                  <button class="grid size-7 place-items-center rounded-full text-dim hover:bg-white/10" onClick={() => setIssued(null)} aria-label={tr('common.close')}>
                    <X class="size-4" />
                  </button>
                </div>
                <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt class="text-dim">{tr('common.username')}</dt>
                  <dd class="font-mono text-[15px] font-semibold select-all">{i().username}</dd>
                  <dt class="text-dim">{tr('common.password')}</dt>
                  <dd class="font-mono text-[15px] font-semibold select-all" data-testid="issued-password">
                    {i().password}
                  </dd>
                  <Show when={linkOf(i())}>
                    {(link) => (
                      <>
                        <dt class="text-dim">{tr('admin.link')}</dt>
                        <dd class="min-w-0">
                          <div class="truncate font-mono text-[13px] text-dim select-all" data-testid="issued-link">
                            {link()}
                          </div>
                          <div class="text-xs text-faint">{tr('admin.linkSub')}</div>
                        </dd>
                      </>
                    )}
                  </Show>
                </dl>
                <div class="mt-3 flex flex-wrap items-center gap-3">
                  <button class="rounded-lg bg-fg px-3 py-1.5 text-sm font-semibold text-bg" onClick={() => void copy(i())}>
                    {tr('admin.copy')}
                  </button>
                  <span class="text-xs text-faint">{tr('admin.copyHint')}</span>
                </div>
              </div>
            )}
          </Show>

          <form onSubmit={create} class="rounded-xl border border-line bg-panel p-4">
            <div class="mb-2.5 font-semibold">{tr('admin.new')}</div>
            <div class="flex flex-wrap gap-2">
              <input
                class={`${input} w-56`}
                placeholder={tr('admin.idHint')}
                autocapitalize="none"
                spellcheck={false}
                value={username()}
                onInput={(e) => setUsername(e.currentTarget.value)}
              />
              <input class={`${input} w-40`} placeholder={tr('admin.nameHint')} maxLength={40} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
              <button class="rounded-lg bg-fg px-4 text-sm font-semibold text-bg disabled:opacity-40" disabled={busy() || !username().trim()}>
                {busy() ? tr('admin.issuing') : tr('admin.issue')}
              </button>
            </div>
            <Show when={formError()}>
              <p class="mt-2 text-sm text-red-300">{formError()}</p>
            </Show>
          </form>

          <div>
            <div class="mb-1 font-semibold">{tr('admin.count', users.data?.length)}</div>
            <For each={users.data ?? []}>
              {(u) => (
                <div class="flex flex-wrap items-center gap-3 border-b border-line py-3">
                  <div class={`grid size-9 place-items-center rounded-full text-sm font-semibold ${u.admin ? 'bg-accent-strong/35' : 'bg-raise'}`}>
                    {u.name.slice(0, 1).toUpperCase()}
                  </div>
                  {/* 폰처럼 좁으면 이름이 찌그러지지 않고 버튼 묶음이 다음 줄로 내려간다 */}
                  <div class="min-w-40 flex-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate font-medium">{u.name}</span>
                      <Show when={u.admin}>
                        <span class={`${badge} bg-accent/15 text-accent`}>{tr('admin.badge')}</span>
                      </Show>
                      <Show when={!u.hasPassword}>
                        <span class={`${badge} bg-amber-400/15 text-amber-300`}>{tr('admin.noPassword')}</span>
                      </Show>
                      <Show when={u.id === me()?.id}>
                        <span class={`${badge} bg-white/10 text-dim`}>{tr('admin.me')}</span>
                      </Show>
                    </div>
                    <div class="truncate text-xs text-faint">
                      {u.identity} · {seen(u.lastSeenAt, u.devices)}
                    </div>
                  </div>
                  <div class="ml-auto flex flex-wrap gap-2">
                    <button
                      class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]"
                      aria-expanded={editing() === u.id}
                      onClick={() => (editing() === u.id ? cancelEdit() : startEdit(u))}
                    >
                      {tr('admin.changeId')}
                    </button>
                    <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => void reset(u)}>
                      {u.hasPassword ? tr('admin.resetPw') : tr('admin.issuePw')}
                    </button>
                    <Show when={u.id !== me()?.id}>
                      <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm text-red-300 hover:bg-white/[0.12]" onClick={() => void remove(u)}>
                        {tr('common.delete')}
                      </button>
                    </Show>
                  </div>
                  <Show when={editing() === u.id}>
                    <form class="flex w-full flex-wrap items-center gap-2 pl-12" onSubmit={(e) => void saveIdentity(e, u)}>
                      <input
                        ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                        class={`${input} max-w-56 min-w-0 flex-1 font-mono aria-invalid:border-red-300/60`}
                        aria-label={tr('admin.newIdAria', u.name)}
                        aria-invalid={!!editError()}
                        aria-describedby={`identity-hint-${u.id}`}
                        placeholder={tr('admin.newIdHint')}
                        autocapitalize="none"
                        spellcheck={false}
                        value={draft()}
                        onInput={(e) => {
                          setDraft(e.currentTarget.value)
                          setEditError(null)
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Escape') return
                          e.stopPropagation()
                          cancelEdit()
                        }}
                      />
                      <button class="h-9 rounded-lg bg-fg px-4 text-sm font-semibold text-bg disabled:opacity-40" disabled={saving() || !draft().trim()}>
                        {saving() ? tr('set.pw.changing') : tr('common.save')}
                      </button>
                      <button type="button" class="h-9 rounded-lg px-3 text-sm text-dim hover:text-fg" onClick={cancelEdit}>
                        {tr('common.cancel')}
                      </button>
                      <Show when={editError()}>
                        <p
                          // 맨 아래 줄(새로 만든 계정)이면 이유가 화면 밖일 수 있다 → 안내 줄까지 보이게
                          ref={(el) => queueMicrotask(() => el.closest('form')?.scrollIntoView({ block: 'nearest' }))}
                          class="w-full text-sm text-red-300"
                          role="alert"
                        >
                          {editError()}
                        </p>
                      </Show>
                      <p id={`identity-hint-${u.id}`} class="w-full text-xs text-faint">
                        {tr('admin.newIdNote')}
                      </p>
                    </form>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  )
}
