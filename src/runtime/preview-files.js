/** A preview owns its input snapshots, node delivery directories and output snapshots. */
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative as pathBetween } from 'node:path'
import { spawn } from 'node:child_process'
import { z } from 'zod'
import { workflowFileKind, workflowFileSettings, checkWorkflowFiles, workflowPlainText } from './workflow-files.ts'

const MiB = 1024 * 1024
export const fileLimit = 100 * MiB
export const imageLimit = 20 * MiB
export const sizeLimit = name => /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?|ico)$/i.test(name)?imageLimit:fileLimit
/** Bound the decoded size before allocating and check the alphabet without a second decode. */
export function decodeFile(data,limit) {
  if (typeof data!=='string'||data.length%4!==0) throw Error('文件编码无效')
  const size=data.length/4*3-(data.endsWith('==')?2:data.endsWith('=')?1:0)
  if (size>limit) throw Error('文件大小超过限制，单张图片最多 20 MiB，文件合计最多 100 MiB')
  const bytes=Buffer.from(data,'base64')
  if (bytes.length!==size || /[^\w+/]/.test(data.slice(0,Math.ceil(size*4/3)))) throw Error('文件编码无效')
  return bytes
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const nameSchema = z.string().min(1).max(200).regex(/^[^\\/\x00-\x1f<>:"|?*]+$/)
  .refine(name => !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name), '文件名无效')
const uploadSchema = z.object({
  name:nameSchema, data:z.string(), variable:z.string().min(1).max(300).default('sys_files'),
  mediaType:z.string().optional(),
})
const types = new Map(Object.entries({
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', pdf:'application/pdf',
  txt:'text/plain', csv:'text/csv', md:'text/markdown', json:'application/json', zip:'application/zip',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}))
export const mime = name => types.get(extname(name).slice(1).toLowerCase()) ?? 'application/octet-stream'

function metadata(path, bytes) {
  const name = basename(path)
  const mediaType = mime(name)
  return {id:randomUUID(),path,name,size:bytes.length,sha256:digest(bytes),type:workflowFileKind(name),mime_type:mediaType,mediaType}
}

// A workflow can supply a display path, but only the current run's captures can supply bytes.
function referenced(inputs, entries) {
  if (!entries.size) return []
  const selected = new Set()
  function visit(value) {
    if (!value || typeof value !== 'object') return
    if (typeof value.path === 'string' && entries.has(value.path)) selected.add(entries.get(value.path))
    for (const item of Object.values(value)) visit(item)
  }
  visit(inputs)
  return [...selected]
}

/** Reject junctions and symlinks in each component, including pre-existing inputs and outputs. */
async function directory(root, relative, create = false) {
  let current = root
  for (const segment of relative.split('/')) {
    current = join(current,nameSchema.parse(segment))
    if (create) {
      try { await mkdir(current,{mode:0o700}) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink() || pathBetween(current,await realpath(current))) throw Error('交付目录包含链接或无效路径')
  }
  return current
}

async function readOrdinary(path, size, signal) {
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || info.size !== size) throw Error('交付文件已变更或不是普通文件')
  const file = await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const now = await file.stat()
    if (now.ino !== info.ino || now.dev !== info.dev || now.nlink !== 1 || !now.isFile()) throw Error('交付文件已变更')
    const bytes = Buffer.alloc(size+1)
    let offset = 0
    while (offset < bytes.length) {
      signal?.throwIfAborted()
      const {bytesRead} = await file.read(bytes,offset,bytes.length-offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== size) throw Error('交付文件已变更')
    return bytes.subarray(0,size)
  } finally { await file.close() }
}

async function localEntries(root, path) {
  const folder = await directory(root,path)
  const entries = []
  for await (const entry of await opendir(folder)) {
    if (entries.length >= 200) throw Error('交付目录条目过多')
    if (!entry.isDirectory() && !entry.isFile()) continue
    entries.push({name:entry.name,kind:entry.isDirectory()?'directory':'file',
      size:(await lstat(join(folder,entry.name))).size})
  }
  return entries.sort((a,b)=>a.name.localeCompare(b.name))
}

function readOnlyWorkspace(host) {
  const mode=host.ctx.get?.('sandboxPolicy')?.resolve(host.session?{session:host.session}:{})?.mode
  if (!['workspace-write','read-only','danger-full-access'].includes(mode)) throw Error('当前 Harness 未提供可用的沙盒策略')
  return mode==='read-only'
}

/** Prepare declared Start files and chat images before graph validation. */
export function previewFiles(run, graph, uploads, inputs, pool) {
  const entries = new Map(), captures = [], files = [], fields = new Map(), staged = new Map()
  const start = graph.nodes.find(n=>n.data.type==='start')
  let total = 0, outputSize = 0
  for (const [i,upload] of z.array(uploadSchema).max(100).parse(uploads ?? []).entries()) {
    const bytes = decodeFile(upload.data,Math.min(sizeLimit(upload.name),fileLimit-total))
    total += bytes.length
    const file = metadata('inputs/'+run+'/'+i+'/'+upload.name,bytes)
    entries.set(file.path,{file,bytes})
    if (upload.variable==='sys_files') {
      if (!file.mediaType.startsWith('image/') || files.length >= 10) throw Error('聊天附件最多 10 张 PNG、JPEG、WebP 或 GIF 图片')
      files.push(file)
    } else {
      if (!fields.has(upload.variable)) fields.set(upload.variable,[])
      fields.get(upload.variable).push(file)
    }
  }
  for (const [variable,list] of fields) {
    if (pool && /\.(files|images)$/.test(variable)) {
      const index = variable.lastIndexOf('.')
      const producer = graph.nodes.find(n=>n.id===variable.slice(0,index))
      if (!producer || !['dsh-agent','code','answer','http-request','workflow-call'].includes(producer.data.type))
        throw Error('未找到指定的上游文件节点')
      if (variable.endsWith('.images') && list.some(file=>!file.mediaType.startsWith('image/'))) throw Error('请选择图片文件')
      pool.push({selector:[producer.id,variable.slice(index+1)],value:list})
      continue
    }
    const field = workflowFileSettings.parse(start?.data.variables?.find(field=>field.variable===variable))
    checkWorkflowFiles(field,list.map(file=>file.name))
    inputs[variable] = field.type==='file' ? list[0] : list
    pool?.push({selector:[start.id,variable],value:inputs[variable]})
  }
  if (files.length) pool?.push({selector:['sys','files'],value:files})

  function capture(batch, environment, root) {
    const size = batch.reduce((sum,item)=>sum+item.bytes.length,0)
    if (captures.length+batch.length>100 || outputSize+size>fileLimit) throw Error('本次交付超过 100 个文件或 100 MiB')
    outputSize += size
    for (const item of batch) {
      entries.set(item.file.path,item)
      captures.push({...item,root})
      if (environment) staged.set(environment+':'+item.file.path,Promise.resolve())
    }
    return batch.map(item=>item.file)
  }

  async function stage(inputs, host, remote, signal) {
    const selected = referenced(inputs,entries)
    if (!selected.length) return
    const root = remote ? null : await realpath(host.cwd)
    for (const {file,bytes} of selected) {
      signal.throwIfAborted()
      const key = (remote?'sandbox':'local')+':'+file.path
      if (!staged.has(key)) {
        if (!remote && readOnlyWorkspace(host)) {
          throw Error('工作区为只读，无法写入附件')
        }
        const put = async () => {
          if (remote) return remote.write(file.path,bytes,signal)
          const parent = await directory(root,file.path.slice(0,file.path.lastIndexOf('/')),true)
          await writeFile(join(parent,file.name),bytes,{flag:'wx',mode:0o600,signal})
        }
        staged.set(key,put())
      }
      await staged.get(key)
    }
  }

  return {
    files, captures, stage,
    async code(items,host,signal) {
      const folder = 'outputs/'+run+'/'+randomUUID()
      const batch = items.map(({name,bytes})=>({
        file:{...metadata(folder+'/'+nameSchema.parse(name),bytes),environment:host?'local':'sandbox'},bytes,
      }))
      if (batch.some(item=>item.bytes.length>sizeLimit(item.file.name))) throw Error('交付图片最多 20 MiB，文件最多 100 MiB')
      let root
      if (host && batch.length && !readOnlyWorkspace(host)) {
        root = await realpath(host.cwd)
        const path = await directory(root,folder,true)
        for (const {file,bytes} of batch) await writeFile(join(path,file.name),bytes,{flag:'wx',mode:0o600,signal})
      }
      return capture(batch,root?'local':null,root)
    },
    data:path=>entries.get(path)?.bytes.toString('base64'),
    hasFiles:inputs=>referenced(inputs,entries).some(({file})=>!file.mediaType.startsWith('image/')),
    hasImages:inputs=>referenced(inputs,entries).some(({file})=>file.mediaType.startsWith('image/')),
    images(inputs) {
      const images=referenced(inputs,entries).filter(({file})=>file.mediaType.startsWith('image/'))
      if (images.reduce((sum,item)=>sum+item.bytes.length,0)>fileLimit) throw Error('图片总大小超过 100 MiB')
      return images.map(({file,bytes})=>({
        type:'workflow-image',url:'data:'+file.mediaType+';base64,'+bytes.toString('base64'),
      }))
    },
    async text(path,parser,request,signal) {
      const entry = entries.get(path)
      if (!entry) throw Error('文件未上传到本次运行')
      const {file,bytes} = entry
      if (workflowPlainText(file.name)) return new TextDecoder('utf-8',{fatal:true}).decode(bytes)
      if (['audio','video'].includes(file.type)) throw Error('文档提取不支持音频和视频文件')
      const parsed = await request('/workflows/parse-document','POST',{name:file.name,data:bytes.toString('base64'),parser},signal)
      return z.string().parse(parsed.text)
    },
    async agent(inputs, host, remote, signal) {
      const key = run+'/'+randomUUID()
      const outputs = 'outputs/'+key, temp = 'temp/'+key
      const environment = remote?'sandbox':'local'
      const root = remote?null:await realpath(host.cwd)
      const readOnly = !remote && readOnlyWorkspace(host)
      let preparing
      async function initialize() {
        await stage(inputs,host,remote,signal)
        if (remote) await remote.directories([outputs,temp],signal)
        else if (!readOnly) {
          await directory(root,outputs,true)
          await directory(root,temp,true)
        }
      }
      if (!remote) await (preparing=initialize())
      return {
        cwd:remote?'/workspace/'+outputs:root,
        prepare:()=>preparing??=initialize(),
        instructions:readOnly?'Workspace is read-only.':remote?[
          'Your sandbox working directory is /workspace/'+outputs+'. Save deliverables here and temporary work in /workspace/'+temp+'/.',
          'Resolve all relative paths from input metadata against /workspace, not the current directory. Keep original inputs and previous outputs unchanged.',
          'The app collects this directory automatically. Do not print local paths or base64.',
        ].join('\n'):[
          'File paths are relative to your current workspace. Treat inputs and earlier outputs as read-only.',
          'Save all deliverables in '+outputs+'/ and temporary work in '+temp+'/.',
          'The app collects files from this delivery directory automatically. Do not print local paths or base64.',
        ].join('\n'),
        async collect() {
          if (readOnly || !preparing) return []
          await preparing
          const batch = []
          let size = 0, folders = 0
          async function scan(path,depth) {
            signal.throwIfAborted()
            if (++folders>100 || depth>8) throw Error('交付目录过多或层级过深')
            const items = remote?await remote.list(path,signal):await localEntries(root,path)
            for (const item of items) {
              if (item.name.startsWith('.') || item.name.startsWith('~$')) continue
              const target = path+'/'+nameSchema.parse(item.name)
              if (item.kind==='directory') { await scan(target,depth+1); continue }
              if (item.kind!=='file') continue
              size += item.size
              if (item.size>sizeLimit(item.name) || size+outputSize>fileLimit || batch.length+captures.length>=100)
                throw Error('交付上限为 100 个文件，单张图片 20 MiB，文件合计 100 MiB')
              const bytes = remote?await remote.read(target,Math.max(1,item.size),signal):await readOrdinary(join(root,target),item.size,signal)
              if (bytes.length!==item.size) throw Error('交付文件已变更')
              batch.push({file:{...metadata(target,bytes),environment},bytes})
            }
          }
          await scan(outputs,0)
          return capture(batch,environment,root)
        },
      }
    },
  }
}

/** Resolve only stored snapshots. The caller never supplies a path to read or launch. */
export async function previewArtifact(db, location, {action,id,run,file}, signal) {
  const row = db.prepare(`SELECT a.info,a.root,a.data FROM preview_files a
    JOIN previews p ON p.id=a.run WHERE p.draft=? AND a.run=? AND a.id=?`).get(
    z.uuid().parse(id),z.uuid().parse(run),z.uuid().parse(file))
  if (!row) throw Error('文件不存在或运行记录已删除')
  const info = JSON.parse(row.info)
  const bytes = Buffer.from(row.data)
  if (digest(bytes)!==info.sha256) throw Error('文件校验失败')
  if (action==='artifact') return {...info,data:bytes.toString('base64')}
  const name = nameSchema.parse(info.name)
  let folder
  if (row.root) {
    folder = await directory(row.root,info.path.slice(0,info.path.lastIndexOf('/')))
  } else {
    folder = await directory(await realpath(location),'exports/'+run+'/'+file,true)
    try { await writeFile(join(folder,name),bytes,{flag:'wx',mode:0o600,signal}) }
    catch (error) { if (error.code!=='EEXIST') throw error }
  }
  const program = process.platform==='win32' ? join(process.env.SystemRoot,'explorer.exe')
    : process.platform==='darwin'?'/usr/bin/open':'/usr/bin/xdg-open'
  signal?.throwIfAborted()
  await new Promise((resolve,reject)=>{
    const child = spawn(program,[folder],{windowsHide:true,stdio:'ignore'})
    child.once('error',reject)
    child.once('spawn',()=>{child.unref();resolve()})
  })
  return {directory:folder}
}
