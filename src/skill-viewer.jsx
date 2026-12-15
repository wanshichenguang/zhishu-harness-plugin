import {useEffect,useState} from 'react'
import {BookOpen, Check, ChevronRight, Code2, Copy, FileText, Folder, Files} from 'lucide-react'
import {MarkdownText} from './controls.jsx'
import {call,studio} from './requests.js'
import './skill-viewer.css'

export const skillZh={
  filter_directory:'仅目录可见',directoryOnly:'未在 Harness 启用',skillTree:'技能文件',skillRaw:'源文件',skillRead:'阅读',
  skillCopy:'复制全文',skillCopied:'已复制',skillFailed:'复制失败，请手动选择文本',skillUnavailable:'该文件不支持文本预览',
  originProject:'当前项目',originUser:'用户目录',originBundle:'Harness 内置',originPlugin:'插件注册',skillHeader:'技能信息',
}
export const skillEn={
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

function FileList({files,selected,select,prefix=''}) {
  const groups=new Map(),leaves=[]
  for(const path of files){
    const relative=path.slice(prefix.length),i=relative.indexOf('/')
    if(i<0){leaves.push(path);continue}
    const dir=relative.slice(0,i)
    if(!groups.has(dir))groups.set(dir,[])
    groups.get(dir).push(path)
  }
  return <>
    {leaves.map(path=><button key={path} title={path} aria-pressed={selected===path} onClick={()=>select(path)}>
      <FileText size={15}/><span>{path.slice(prefix.length)}</span>
    </button>)}
    {[...groups].map(([dir,children])=><details key={dir} open>
      <summary><ChevronRight size={13}/><Folder size={15}/><span>{dir}</span></summary>
      <div><FileList files={children} prefix={prefix+dir+'/'} selected={selected} select={select}/></div>
    </details>)}
  </>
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
  const name=native?.name,sessionId=native?.sessionId
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal
    async function read(){
      if(!marketId)return studio('skillPreview',{name,sessionId,id:local,file},signal)
      const paths=data.files?.length?data.files:['SKILL.md']
      const entry=paths.find(path=>/(^|\/)skill\.md$/i.test(path))??paths[0]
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
      <div className="zs-skill-tree"><FileList files={files} selected={page?.file||file} select={choose}/></div>
    </aside>
    {error?<p role="alert">{error}</p>:!page?<p role="status">{t('loadingData')}</p>:typeof page.content!=='string'?
      <p role="status">{page.reason||t('skillUnavailable')}</p>:<Document key={page.file} {...page} t={t}/>}
  </section>
}
