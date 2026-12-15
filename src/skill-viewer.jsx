import {useEffect,useMemo,useState} from 'react'
import {BookOpen, Check, ChevronRight, Code2, Copy, FileText, Folder, Files} from 'lucide-react'
import {MarkdownText} from './controls.jsx'
import {call,studio} from './requests.js'
import './skill-viewer.css'

export const skillZh={
  skillCommand:'调用命令',
  filter_directory:'仅目录可见',directoryOnly:'未在 Harness 启用',skillTree:'技能文件',skillRaw:'源文件',skillRead:'阅读',
  skillCopy:'复制全文',skillCopied:'已复制',skillFailed:'复制失败，请手动选择文本',skillUnavailable:'该文件不支持文本预览',
  originProject:'当前项目',originUser:'用户目录',originBundle:'Harness 内置',originPlugin:'插件注册',skillHeader:'技能信息',
}
export const skillEn={
  skillCommand:'Command',
  filter_directory:'Catalog only',directoryOnly:'Not active in Harness',skillTree:'Skill files',skillRaw:'Source',skillRead:'Read',
  skillCopy:'Copy file',skillCopied:'Copied',skillFailed:'Unable to copy. Select the text manually.',skillUnavailable:'Preview unavailable for this file',
  originProject:'Project',originUser:'User directory',originBundle:'Bundled with Harness',originPlugin:'Plugin',skillHeader:'Metadata',
}

export function skillStatus(skill,t){
  return t(skill.discoveredOnly?'directoryOnly':skill.modelInvocable===false?'userOnly':'modelSkill')
}

export function skillOrigin(skill,t){
  const source=skill.source
  if(source==='bundled')return t('originBundle')
  if(source==='runtime'||skill.name==='zhishu-platform')return t('originPlugin')
  const match=/^(project|user)-(agents|dsh)$/.exec(source)
  return match?t(match[1]==='user'?'originUser':'originProject')+' · .'+match[2]+'/skills':String(source||'Harness')
}

const order=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'})
const isEntry=path=>/(^|\/)skill\.md$/i.test(path)

// Strip a ZIP's optional wrapper directory only for display. Keep the lookup paths intact.
function skillTree(files){
  const entry=files.find(isEntry)
  const prefix=entry?.slice(0,entry.lastIndexOf('/')+1)??''
  const root=new Map()
  for(const path of files){
    const parts=(path.startsWith(prefix)?path.slice(prefix.length):path).split('/')
    let folder=root
    for(const dir of parts.slice(0,-1)){
      if(!folder.has(dir))folder.set(dir,{name:dir,children:new Map()})
      folder=folder.get(dir).children
    }
    const name=parts.at(-1)
    folder.set(name,{name,path})
  }
  function sorted(folder){
    const rank=item=>item.children?1:item.path===entry?0:2
    return [...folder.values()].sort((a,b)=>rank(a)-rank(b)||order.compare(a.name,b.name))
      .map(item=>item.children?{name:item.name,children:sorted(item.children)}:item)
  }
  return sorted(root)
}

function FileList({items,selected,select}) {
  return items.map(({name,path,children})=>children?
    <details key={name}>
      <summary title={name}><ChevronRight size={13}/><Folder size={15}/><span>{name}</span></summary>
      <div><FileList items={children} selected={selected} select={select}/></div>
    </details>:
    <button key={path} title={path} aria-pressed={selected===path} onClick={()=>select(path)}>
      <FileText size={15}/><span>{name}</span>
    </button>)
}

const noImages={resolve:()=>''}

function Document({file,content,t}){
  const [raw,source]=useState(false),[status,setStatus]=useState('')
  const markdown=/\.mdx?$/i.test(file)
  const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)
  async function copy(){
    try{await navigator.clipboard.writeText(content);setStatus('skillCopied')}
    catch{setStatus('skillFailed')}
  }
  return <div className="zs-skill-document">
    <div className="zs-skill-bar">
      <FileText size={16}/><strong title={file}>{file}</strong>
      {markdown&&<button onClick={()=>source(!raw)}>{raw?<BookOpen size={14}/>:<Code2 size={14}/>}{t(raw?'skillRead':'skillRaw')}</button>}
      <button onClick={copy}>{status==='skillCopied'?<Check size={14}/>:<Copy size={14}/>}{t(status||'skillCopy')}</button>
    </div>
    <div className="zs-skill-reader" key={String(raw)} tabIndex={0}>
      {!markdown||raw?<pre>{content}</pre>:<>
        {header&&<details className="zs-skill-header"><summary>{t('skillHeader')} · YAML</summary><pre>{header[1]}</pre></details>}
        <MarkdownText text={content.slice(header?.[0].length??0)} pathImages={noImages}/>
      </>}
    </div>
  </div>
}

/** Resolve each selection through its original catalog, never an absolute client path. */
export function SkillViewer({native,local,marketId,data,t}){
  const [files,setFiles]=useState([]),[file,choose]=useState(''),[page,show]=useState(null),[error,report]=useState('')
  const tree=useMemo(()=>skillTree(files),[files])
  const name=native?.name,sessionId=native?.sessionId
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal
    async function read(){
      if(!marketId)return studio('skillPreview',{name,sessionId,id:local,file},signal)
      const paths=data.files?.length?data.files:['SKILL.md']
      const entry=paths.find(isEntry)??paths[0]
      const selected=file||entry
      const result=selected===entry&&data.content!=null?data:await call('GET','/resources/'+marketId+'/file?'+new URLSearchParams({path:selected}),undefined,signal)
      return {files:paths,file:selected,content:result.content,reason:result.reason}
    }
    report('');show(null)
    read().then(result=>{
      if(signal.aborted)return
      setFiles(result.files)
      show(result)
    },e=>{if(!signal.aborted)report(e.message)})
    return ()=>controller.abort()
  },[name,sessionId,local,marketId,data,file])
  return <section className="zs-skill-browser">
    <aside>
      {native&&<div className="zs-skill-about">
        <strong>{skillOrigin(native,t)}</strong><small>{skillStatus(native,t)}</small>
        <p>{native.description}</p>
        {native.whenToUse&&<p>{native.whenToUse}</p>}
        {native.path&&<code>{native.path}</code>}
      </div>}
      <div className="zs-skill-bar"><Files size={16}/><strong>{t('skillTree')}</strong>{files.length}</div>
      <div className="zs-skill-tree"><FileList items={tree} selected={page?.file||file} select={choose}/></div>
    </aside>
    {error?<p role="alert">{error}</p>:!page?<p role="status">{t('loadingData')}</p>:typeof page.content!=='string'?
      <p role="status">{page.reason||t('skillUnavailable')}</p>:<Document key={page.file} {...page} t={t}/>}
  </section>
}
