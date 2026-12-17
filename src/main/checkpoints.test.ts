import { afterEach, expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowed, capture, difference, restoreFiles } from './checkpoints'

const cleanup: string[] = []
async function folder() {
  const root = await mkdtemp(join(tmpdir(), 'wwg-restore-'))
  cleanup.push(root)
  const at = (name: string) => join(root, name)
  const put = (name: string, text: string) => writeFile(at(name), text)
  const read = (name: string) => readFile(at(name), 'utf8')
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8' })
  return { root, at, put, read, git }
}
afterEach(async () => { for (const dir of cleanup.splice(0)) await rm(dir, { recursive: true, force: true }) })
const yes = async () => true

test('여러 차례의 생성·수정·삭제와 권한을 되돌린 뒤 취소할 수 있다', async () => {
  const { root, at, put, read } = await folder()
  await mkdir(at('경로'))
  await put('경로/a b.txt', '첫 줄')
  await put('code', '사용자가 직접 편집')
  await chmod(at('code'), 0o755)
  const a = await capture(root)
  await put('code', '1')
  await chmod(at('code'), 0o644)
  await put('new', '생성')
  await rm(at('경로'), { recursive:true })
  const b = await capture(root)
  await put('code', '2')
  const c = await capture(root)
  const points = [difference(a,b), difference(b,c)]
  const ask = vi.fn(async (_message:string) => false)
  expect(await restoreFiles(root, points, ask)).toBeNull()
  expect(ask.mock.calls[0][0]).toContain('삭제  new')
  expect(await read('code')).toBe('2')
  const result = await restoreFiles(root, points, yes)
  expect(result?.inverse?.changes).toHaveLength(3)
  expect(await read('경로/a b.txt')).toBe('첫 줄')
  expect(await read('code')).toBe('사용자가 직접 편집')
  expect((await stat(at('code'))).mode & 0o777).toBe(0o755)
  await expect(read('new')).rejects.toThrow()
  await restoreFiles(root, [result!.inverse!], yes, true)
  expect(await read('new')).toBe('생성')
  expect(await read('code')).toBe('2')
  expect((await readdir(root)).filter(p => p.startsWith('.wwg-'))).toEqual([])
})

test('작업이 끝난 뒤의 편집, 차례 사이의 편집, 확인 도중의 편집을 보호한다', async () => {
  const { root, put, read } = await folder()
  const before = await capture(root)
  for (const file of ['a','b','c']) await put(file, 'agent')
  const p = difference(before, await capture(root))
  await put('a','user')
  const between = await capture(root)
  await put('a','again')
  const q = difference(between,await capture(root))
  await put('b','outside')
  const result = await restoreFiles(root,[p,q],yes)
  expect(result?.inverse?.changes.map(c=>c.path)).toEqual(['c'])
  expect(await read('a')).toBe('again')
  expect(await read('b')).toBe('outside')
  await put('c','agent')
  await expect(restoreFiles(root,[p,q],async () => { await put('c','new edit'); return true })).rejects.toThrow('확인하는 동안')
  expect(await read('c')).toBe('new edit')
})

test('경로 이탈, 비밀 파일, 심볼릭 링크와 하드 링크, 바이너리를 제외한다',async () => {
  for (const name of ['../x','/abs','a/../b','a/.git/config','a//b','a\nb','.env.local','keys/private.pem','auth.json','node_modules/file','id_rsa','abc\\def']) expect(allowed(name)).toBe(false)
  const { root, at, put } = await folder()
  const outside = await folder()
  await outside.put('victim','secret')
  const before = await capture(root)
  await put('.env','key')
  await put('binary','x\0y')
  await put('large','a'.repeat(1024*1024+1))
  await symlink(outside.root,at('pointer'))
  await link(outside.at('victim'),at('hard'))
  const p = difference(before,await capture(root))
  expect(p.changes).toEqual([])
  expect(await outside.read('victim')).toBe('secret')
  await expect(restoreFiles(root,[{...p,changes:[{ path:'../x',before:null,after:null }]}],yes)).rejects.toThrow()
})

test('확인창에서 상위 폴더가 링크로 바뀌면 바깥 파일에 손대지 않는다',async () => {
  const { root, at, put } = await folder()
  const outside = await folder()
  await mkdir(at('src'))
  const a = await capture(root)
  await put('src/x','same')
  await outside.put('x','same')
  const p = difference(a,await capture(root))
  await expect(restoreFiles(root,[p],async () => {
    await rename(at('src'),at('kept'))
    await symlink(outside.root,at('src'))
    return true
  })).rejects.toThrow()
  expect(await outside.read('x')).toBe('same')
})

test('Git에서는 무시 목록과 인덱스를 보존하며 HEAD가 바뀌면 중단한다', async () => {
  const { root, put, at, read, git } = await folder()
  git('init','-q')
  await put('.gitignore','cache/\n')
  await put('file','staged')
  git('add','file','.gitignore')
  await put('file','기존 수정')
  await mkdir(at('cache'))
  const a = await capture(root)
  await put('cache/output','ignore')
  await put('file','작업 후')
  const p = difference(a, await capture(root))
  expect(p.changes.map(c=>c.path)).toEqual(['file'])
  await restoreFiles(root,[p],yes)
  expect(await read('file')).toBe('기존 수정')
  expect(git('show',':file')).toBe('staged')
  expect(await read('cache/output')).toBe('ignore')
  git('-c','user.name=WWG Test','-c','user.email=wwg@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','test')
  await expect(restoreFiles(root,[p],yes)).rejects.toThrow('기준점')
  await unlink(at('file'))
})

test('취소용 사본을 저장할 수 없으면 복원을 시작하지 않는다',async () => {
  const {root,put,read}=await folder()
  const before=await capture(root)
  await put('new','소중한 변경')
  const p=difference(before,await capture(root))
  await expect(restoreFiles(root,[p], yes,false,async()=>{throw Error('공간 부족')})).rejects.toThrow('공간 부족')
  expect(await read('new')).toBe('소중한 변경')
})

test('큰 변경도 모든 경로를 확인하고 마지막 목록에서 취소할 수 있다',async()=>{
  const {root,put}=await folder()
  const before=await capture(root)
  for(let i=0;i<16;i++)await put('new-'+i,'new')
  const p=difference(before,await capture(root))
  const prompts:string[]=[]
  expect(await restoreFiles(root,[p], async (m,more)=>{prompts.push(m);return !!more})).toBeNull()
  expect(prompts).toHaveLength(2)
  expect(prompts.join('').split('삭제  new-')).toHaveLength(17)
  expect(await readdir(root)).toHaveLength(16)
})
