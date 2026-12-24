/** Read only skill entries selected by the Host registry, user roots or account-owned installations. */
import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { zipSync } from 'fflate'
import { parse, stringify } from 'yaml'
import { z } from 'zod'
import { skillEntryLimit, skillExpandedLimit, skillManifestLimit, skillZipLimit } from '../skill-limits.js'
import { PlatformError } from './errors.ts'

const main = 'SKILL.md'
const limit = 512 * 1024
const unavailable = () => new PlatformError(422, '技能文件不可用，可能已删除、包含敏感信息、不是文本或超过 512 KiB')
const session = z.string().min(1).max(256).nullish()
const name = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const hidden = /^(?:\.|node_modules$|__pycache__$)|(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|api[_-]?key|private[_-]?key|id_rsa|id_ed25519)(?:[._-]|$)|\.(?:key|pem|p12|pfx|jks|kdbx|sqlite|db)$/i

function visible(part) {
  return !hidden.test(part) && !/[\\:\x00-\x1f]|[. ]$/.test(part)
}

function plain(text) {
  if (Buffer.byteLength(text) > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) throw unavailable()
  return text
}

async function readText(path, signal, registeredEntry = false) {
  signal.throwIfAborted()
  const stat = await lstat(path)
  // pnpm hard-links the registered entry from its content store. Supporting files stay isolated.
  if (!stat.isFile() || (!registeredEntry && stat.nlink !== 1) || stat.size > limit) throw unavailable()
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await handle.stat()
    if (stat.dev !== current.dev || stat.ino !== current.ino || current.size > limit) throw unavailable()
    const bytes = Buffer.alloc(current.size)
    const {bytesRead} = await handle.read(bytes)
    signal.throwIfAborted()
    if (bytesRead !== current.size) throw unavailable()
    return plain(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } finally {
    await handle.close()
  }
}

/** Allow only the selected, unpacked skill's entry and reference documents. */
export async function selectedSkillText(entry, requested, signal) {
  const root=dirname(entry)
  const parts=relative(root,requested).split(sep)
  if (parts.length===1 && parts[0].toLowerCase()==='skill.md') parts[0]=basename(entry)
  else if(parts.length<2 || parts[0]!=='references') throw unavailable()
  if (!parts.every(visible) || !(await lstat(root)).isDirectory()) throw unavailable()
  const base=await realpath(root)
  let target=base
  for (const part of parts) {
    signal.throwIfAborted()
    target=join(target,part)
    if ((await lstat(target)).isSymbolicLink()) throw unavailable()
  }
  if (relative(target,await realpath(target))) throw unavailable()
  return readText(target,signal)
}

// Flat .md skills share a parent with other skills and do not own their siblings.
async function inventory(path, signal, inline) {
  if (!isAbsolute(path) || !visible(basename(path))) throw unavailable()
  if (inline === undefined && !(await lstat(path)).isFile()) throw unavailable()
  if (!(await lstat(dirname(path))).isDirectory()) throw unavailable()
  const root = await realpath(dirname(path))
  const files = new Map([[main, basename(path)]])
  let remaining = 1000, skipped = 0
  async function walk(prefix, depth) {
    const directory = join(root, prefix)
    if (!(await lstat(directory)).isDirectory() || relative(directory, await realpath(directory))) throw unavailable()
    for (const item of await readdir(directory, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (--remaining < 0 || depth > 16) throw new PlatformError(422, '技能目录过大，无法预览')
      if (!visible(item.name)) { skipped++; continue }
      const file = prefix + item.name
      if (item.isDirectory()) await walk(file + '/', depth + 1)
      else if (item.isFile() && file !== basename(path)) files.set(file, file)
      else if (!item.isFile()) skipped++
    }
  }
  if (basename(path).toLowerCase() === 'skill.md') await walk('', 0)
  return { files, root, skipped }
}

async function readEntry({files, root}, file, signal, inline, registered = false) {
  const child = files.get(file)
  if (!child) throw unavailable()
  if (file === main && inline !== undefined) return plain(inline)
  const selected = join(root, child)
  if (relative(selected, await realpath(selected)) !== '') throw unavailable()
  return readText(selected, signal, registered && file===main)
}

async function preview(path, requested, signal, inline, registered = false) {
  const entry = await inventory(path, signal, inline)
  const file = requested || main
  return { files:[main, ...[...entry.files.keys()].slice(1).sort()], file, content:await readEntry(entry, file, signal, inline, registered) }
}

async function supplement(rows, root, source, signal) {
  let entries
  try {
    if (!(await lstat(root)).isDirectory()) return
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return
    throw error
  }
  for (const item of entries.sort((a,b) => a.name.localeCompare(b.name))) {
    signal.throwIfAborted()
    if (!visible(item.name)) continue
    const path = join(root, item.name, item.isDirectory() ? main : '')
    if (!item.isDirectory() && !(item.isFile() && item.name.endsWith('.md'))) continue
    let data
    try {
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(await readText(path, signal))
      if (!header) continue
      data = parse(header[1], { maxAliasCount: 0, logLevel: 'error' })
    } catch {
      // Missing, malformed or unreadable supplemental entries do not hide registered skills.
      signal.throwIfAborted()
      continue
    }
    if (!name.safeParse(data?.name).success || rows.has(data.name) || typeof data.description !== 'string' ||
        !data.description.trim() || /^(false|no|off|0)$/i.test(String(data['user-invocable']))) continue
    rows.set(data.name, { name:data.name, description:data.description, source, path, discoveredOnly:true,
      modelInvocable:false, whenToUse:typeof data.whenToUse === 'string' ? data.whenToUse : undefined })
  }
}

async function catalog(ctx, sessionId, signal, selected) {
  const presets = ctx.get?.('agentPresets')
  const agent = sessionId ? ctx.agents.get(sessionId) : undefined
  const registry = (agent && presets?.serviceFor?.(agent, 'skills')) ?? ctx.skills
  let cwd = agent?.session.header.cwd
  let preset
  if (sessionId && !agent) {
    const query = ctx.get?.('sessionQuery')
    if (query) {
      const observation = await query.observeSession(sessionId, { signal })
      try {
        cwd = observation.header.cwd
        preset = observation.projections?.values.agentPreset
      } finally {
        observation[Symbol.dispose]()
      }
    }
  }
  const lookup = { signal, cwd, scope: agent ?? (sessionId ? await presets?.standingKeyFor?.(preset ?? undefined) : undefined) }
  const rows = new Map()
  for (const skill of await registry.list(lookup)) {
    const { name, description, source, path, invocation, whenToUse } = skill
    rows.set(name, invocation?.userInvocable === false ? null : {
      name, description, source, path, whenToUse, modelInvocable: invocation?.modelInvocable !== false,
    })
  }
  if (!rows.has(selected)) await supplement(rows, resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'skills'), 'user-dsh', signal)
  if (!rows.has(selected)) await supplement(rows, resolve(process.env.DSH_AGENTS_HOME?.trim() || join(homedir(), '.agents'), 'skills'), 'user-agents', signal)
  signal.throwIfAborted()
  return { rows, lookup, registry }
}

/** List the session's user-invocable skills and mark unregistered local manifests separately. */
export async function globalSkills(ctx, args, signal) {
  const { rows } = await catalog(ctx, session.parse(args.sessionId), signal)
  return [...rows.values()].filter(Boolean)
}

const supportText = /\.(?:mdx?|txt|rst|json[cl]?|ya?ml|toml|xml|csv|tsv|html?|css|less|scss|[cm]?[jt]sx?|pyi?|sh|bash|zsh|ps1|psm1|bat|cmd|rb|rs|go|java|lua|sql|jinja2?|j2|ini|cfg|conf|properties|graphql)$/i
const unsafePart = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|^(?:__proto__|constructor|prototype)$/i
const privateValue = /(?:^|[\s"'])(?:authorization|api[_-]?key|password|client[_-]?secret|(?:access|refresh)[_-]?token)["']?\s*[:=]\s*["']?(?:Bearer\s+)?[a-z\d+/-][\w.+/=-]{11,}/im
const manualOnly = () => new PlatformError(422, '此技能不允许模型调用，不能导入到工作流')

/** Re-resolve a Host skill for each preview or confirmation; never accept a root path from the UI. */
export async function prepareSkillImport(ctx, args, signal) {
  try {
    const key=name.parse(args.name)
    if (key.length > 61) throw new PlatformError(422, '技能名称过长，加入 zs- 前缀后不能超过 64 个字符')
    const {rows,lookup,registry}=await catalog(ctx,session.parse(args.sessionId),signal,key)
    const row=rows.get(key)
    if (!row) throw unavailable()
    if (!row.discoveredOnly && !row.modelInvocable) throw manualOnly()
    const skill=row.discoveredOnly ? row : await registry.get(key,lookup)
    if (!skill || skill.name !== key || skill.invocation?.userInvocable === false) throw unavailable()
    if (skill.invocation?.modelInvocable === false) throw manualOnly()
    const inline=skill.path ? undefined : skill.content
    const path=skill.path ?? (skill.resourceBase?.kind === 'directory' ? join(skill.resourceBase.path,main) : undefined)
    if (!skill.path && typeof inline !== 'string') throw unavailable()
    const source=path && await inventory(path,signal,inline)
    let content=source ? await readEntry(source,main,signal,inline,!row.discoveredOnly) : plain(inline)
    content=content.replace(/^\uFEFF/,'').replaceAll('\r\n','\n')
    const header=/^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content)
    const metadata=header ? parse(header[1],{maxAliasCount:0,logLevel:'error'}) : null
    if (header && metadata?.name !== key) throw new PlatformError(422, '技能名称与 SKILL.md 不一致，请刷新技能列表')
    if (metadata && (['user-invocable','model-invocable','modelInvocable','userInvocable'].some(field =>
        Object.hasOwn(metadata,field) && !/^(true|yes|on|1)$/i.test(String(metadata[field]))) ||
        ['disable-model-invocation','disableModelInvocation'].some(field =>
          Object.hasOwn(metadata,field) && !/^(false|no|off|0)$/i.test(String(metadata[field]))))) throw manualOnly()
    const description=z.string().trim().min(1).max(2000).parse(header ? metadata.description : skill.description)
    if (!header) {
      if (row.discoveredOnly || content.startsWith('---\n')) throw unavailable()
      content='---\n'+stringify({name:key,description})+'---\n'+content
    }
    if (privateValue.test(content)) throw unavailable()
    const archive=Object.create(null)
    archive[main]=Buffer.from(content)
    const files=[main], seen=new Set(['skill.md'])
    let bytes=archive[main].length, skipped=source?.skipped ?? 0
    if (bytes > skillManifestLimit) throw new PlatformError(422, 'SKILL.md 不能超过 500 KB')
    for (const file of source ? [...source.files.keys()].slice(1).sort() : []) {
      signal.throwIfAborted()
      if (!supportText.test(file) || file.length > 240 || file.split('/').some(part=>unsafePart.test(part)) ||
          /(?:^|\/)skill\.md$/i.test(file) || seen.has(file.toLowerCase())) { skipped++; continue }
      let text
      try { text=await readEntry(source,file,signal) }
      catch {
        // A broken link, a concurrent removal or non-text data excludes this attachment only.
        signal.throwIfAborted()
        skipped++
        continue
      }
      if (privateValue.test(text)) { skipped++; continue }
      bytes+=Buffer.byteLength(text)
      if (files.length >= skillEntryLimit || bytes > skillExpandedLimit)
        throw new PlatformError(422, '可导入的技能文件超过 100 项或 10 MiB，请精简后重试')
      archive[file]=Buffer.from(text)
      files.push(file)
      seen.add(file.toLowerCase())
    }
    signal.throwIfAborted()
    const hash=createHash('sha256')
    for (const file of files) hash.update(JSON.stringify([file,archive[file].length])).update(archive[file])
    const packed=zipSync(archive,{level:3})
    if (packed.length > skillZipLimit) throw new PlatformError(422, '技能 ZIP 不能超过 5 MiB')
    return {slug:key,name:key,description,files,bytes,skipped,digest:hash.digest('hex'),zip:Buffer.from(packed).toString('base64')}
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof PlatformError ? error : unavailable()
  }
}

/** Resolve a skill by name or account-local installation ID before serving its inert source. */
export async function skillPreview(ctx, installed, args, signal) {
  const file = z.string().max(1024).optional().parse(args.file) || main
  try {
    if (args.id !== undefined) {
      const entry = installed.get(z.uuid().parse(args.id))
      if (!entry || args.name !== undefined) throw unavailable()
      return await preview(entry.path, file, signal)
    }
    const key = name.parse(args.name)
    const { rows, lookup, registry } = await catalog(ctx, session.parse(args.sessionId), signal, key)
    const row = rows.get(key)
    if (!row) throw unavailable()
    if (row.discoveredOnly) return await preview(row.path, file, signal)
    const skill = await registry.get(key, lookup)
    if (!skill || skill.invocation?.userInvocable === false) throw unavailable()
    if (skill.path) return await preview(skill.path, file, signal, undefined, true)
    if (skill.resourceBase?.kind === 'directory') return await preview(join(skill.resourceBase.path, main), file, signal, skill.content)
    if (file !== main) throw unavailable()
    return { files:[main], file, content:plain(skill.content) }
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof PlatformError ? error : unavailable()
  }
}
