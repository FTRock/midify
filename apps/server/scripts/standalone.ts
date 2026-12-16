/** Linux 배포판 진입점. 서버 모듈이 env를 읽기 전에 DB와 쓰기 가능한 경로를 정한다. */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const data = resolve(Bun.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'midify')
const cache = resolve(Bun.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'midify')

// postgres는 공유 라이브러리와 함께 실제 파일로 있어야 한다. 완전히 풀린 버전만 재사용한다.
async function postgresBin() {
  const archive = await Bun.file(join(import.meta.dir, 'postgres.tar.gz')).bytes()
  const hash = new Bun.CryptoHasher('sha256').update(archive).digest('hex').slice(0, 16)
  const dir = join(cache, `postgres-${hash}`)
  if (!existsSync(dir)) {
    await mkdir(cache, { recursive: true })
    const tmp = await mkdtemp(join(cache, '.postgres-'))
    try {
      await new Bun.Archive(archive).extract(tmp)
      await rename(tmp, dir)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }
  return join(dir, 'bin')
}

async function localDatabase() {
  if (process.getuid?.() === 0) throw new Error('내장 PostgreSQL은 sudo 없이 일반 사용자로 실행하세요.')
  const bin = await postgresBin()
  const dir = join(data, 'pg')
  const run = (program: string, ...args: string[]) => {
    const result = Bun.spawnSync([join(bin, program), ...args], { stdout: 'ignore', stderr: 'inherit' })
    if (!result.success) throw new Error(`${program} 실패 (data: ${dir})`)
  }
  if (!existsSync(join(dir, 'PG_VERSION'))) {
    await mkdir(data, { recursive: true })
    // TCP는 열지 않는다. 소켓은 소유자만 접근할 수 있는 PGDATA(0700) 안에 둔다.
    run(
      'initdb', '-D', dir, '-U', 'midify', '--encoding=UTF8', '--locale=C',
      '--auth-host=reject', '--auth-local=trust', '--set=listen_addresses=',
      '--set=unix_socket_directories=.', '--set=port=5432', '--set=log_min_messages=warning',
    )
  }
  Bun.env.DATABASE_URL = `postgres://midify@${encodeURIComponent(dir)}:5432/postgres?sslmode=disable`
  // 실행 중인 서버에 대해 admin을 호출해도 그 서버의 DB를 종료하지 않는다.
  if (Bun.spawnSync([join(bin, 'pg_ctl'), 'status', '-D', dir]).success) return
  run('pg_ctl', 'start', '-s', '-w', '-D', dir)
  process.once('exit', () => run('pg_ctl', 'stop', '-s', '-w', '-m', 'fast', '-D', dir))
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(0))
}

const usage = `midify [serve]          서버 시작 (기본 http://127.0.0.1:3000)
midify admin [아이디]   관리자 생성 또는 비밀번호 재발급 (기본 admin)

데이터: ${data}
환경 변수: HOST, PORT, MEDIA_DIR, DATABASE_URL (미지정 시 내장 PostgreSQL)`
if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
  console.log(usage)
  process.exit(0)
}
// admin.ts가 소스 실행 때와 똑같이 argv[2]에서 아이디를 읽도록 명령 이름만 뺀다.
const command = process.argv.splice(2, 1)[0] ?? 'serve'
const valid = command === 'admin' ? process.argv.length <= 3 : command === 'serve' && process.argv.length === 2
if (!valid) {
  console.error(usage)
  process.exit(1)
}

process.umask(0o077)
Bun.env.NODE_ENV = 'production'
Bun.env.MEDIA_DIR ||= join(data, 'media')
try {
  if (!Bun.env.DATABASE_URL) await localDatabase()
  if (command === 'admin') await import('./admin.ts')
  else await import('../src/main.ts')
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.message)
  process.exit(1)
}
