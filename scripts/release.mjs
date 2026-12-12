/** Publish a verified commit, never an uncommitted local build. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const run = (file, ...args) => execFileSync(file, args, { cwd: root, encoding: 'utf8' }).trim()
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tag = 'v' + version
const repo = 'wanshichenguang/zhishu-harness-plugin'
const target = run('git', 'rev-parse', 'HEAD')
const notes = process.argv[2]
if (!notes || !process.env.npm_execpath) throw new Error('Use pnpm release:github <release-notes-file>')
if (run('git', 'status', '--porcelain')) throw new Error('Commit changes first')
if (run('gh', 'api', 'repos/' + repo + '/commits/main', '--jq', '.sha') !== target) {
  throw new Error('Test and push this commit to main first')
}
const out = mkdtempSync(join(tmpdir(), 'zhishu-release-'))
run(process.execPath, process.env.npm_execpath, 'pack', '--pack-destination', out)
const file = name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz'
const archive = join(out, file)
const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')
const body = readFileSync(notes, 'utf8').trim() + '\n\nSHA-256 (' + file + '): `' + digest + '`'
console.log(run('gh', 'release', 'create', tag, archive, '--repo', repo, '--target', target,
  '--title', '智枢 ' + tag, '--notes', body, ...(version.includes('-') ? ['--prerelease'] : [])))
