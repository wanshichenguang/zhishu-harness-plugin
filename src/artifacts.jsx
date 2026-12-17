import { useEffect, useRef, useState } from 'react'
import { Download, FileArchive, FileImage, FileSpreadsheet, FileText, FolderOpen, LoaderCircle } from 'lucide-react'
import { zipSync } from 'fflate'
import { Modal, fileSizeText } from './controls.jsx'
import { call, studio } from './requests.js'
import { officeText } from './office-preview.ts'
import './artifacts.css'

export const artifactZh = {
  generatedFiles:'生成的文件', saveFile:'下载', saveAll:'全部下载', folder:'打开所在目录', previewFile:'预览',
  textExcerpt:'只预览前 256 KB，下载可查看全文。', fileUnavailable:'无法读取文件，请重试。',
  pdfUnavailable:'如果预览无法显示，请下载后打开。',
  officeExcerpt:'仅预览文档文字，下载可查看完整排版。',
}
export const artifactEn = {
  generatedFiles:'Generated files', saveFile:'Download', saveAll:'Download all', folder:'Show in folder', previewFile:'Preview',
  textExcerpt:'Showing the first 256 KB. Download for the full text.', fileUnavailable:'Unable to read the file. Try again.',
  pdfUnavailable:'If preview is unavailable, download the file to open it.',
  officeExcerpt:'Text preview only. Download to see the original formatting.',
}

const images = { png:'image/png', gif:'image/gif', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp' }
const textFiles = new Set('txt md markdown csv tsv json jsonl xml log yaml yml html css js ts py sql svg'.split(' '))
const fileName = file => (file.name || file.path).split(/[\\/]/).pop()
const extension = name => name.split('.').pop().toLowerCase()
const imageType = ext => Object.hasOwn(images, ext) ? images[ext] : undefined

function download(name, blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

async function read({ id, run, hosted }, file, signal) {
  const response = hosted
    ? await call('GET', '/workflow-apps/' + id + '/runs/' + run + '/artifact?path=' + encodeURIComponent(file.path), null, signal)
    : await studio('artifact', { id, run, file:file.id }, signal)
  signal.throwIfAborted()
  if (hosted ? response.path!==file.path : response.id!==file.id) throw new Error()
  const data = decode(response.data)
  if (data.length!==file.size) throw new Error()
  return data
}

function decode(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value)
  const raw = atob(value), data = new Uint8Array(raw.length)
  for (let i=0; i<raw.length; i++) data[i] = raw.charCodeAt(i)
  return data
}

function FileRow({ context, file, t }) {
  const name = fileName(file), ext = extension(name), image = imageType(ext), text = textFiles.has(ext)
  const office = ['docx','xlsx','pptx'].includes(ext)
  const previewable = image || text || office || ext === 'pdf'
  const Icon = image ? FileImage : ['xlsx','xls','csv','tsv'].includes(ext) ? FileSpreadsheet : ext === 'zip' ? FileArchive : FileText
  const [preview, show] = useState(false), [busy, wait] = useState(false), [error, report] = useState('')
  const [content, setContent] = useState(null), [officePreview, setOfficePreview] = useState('')
  const source = useRef(null)
  const { id, run, hosted } = context
  useEffect(() => {
    const controller = new AbortController()
    let promise
    source.current = {
      signal:controller.signal,
      load() {
        if (!promise) promise = read({ id, run, hosted }, file, controller.signal)
          .then(bytes => {
            controller.signal.throwIfAborted()
            const blob = new Blob([bytes], { type:image || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream') })
            const content = { blob, url:image || ext === 'pdf' ? URL.createObjectURL(blob) : '',
              text:text ? new TextDecoder().decode(bytes.subarray(0, 262144)) : '' }
            setContent(content)
            return content
          }).catch(error => { promise = null; throw error })
        return promise
      },
    }
    return () => controller.abort()
  }, [id, run, hosted, file.id, file.path])
  useEffect(() => () => { if (content?.url) URL.revokeObjectURL(content.url) }, [content])
  async function act(action) {
    const { signal, load } = source.current
    report(''); wait(true)
    try {
      if (action === 'folder') await studio('revealArtifact', { id, run, file:file.id }, signal)
      else {
        const result = await load()
        signal.throwIfAborted()
        if (action === 'save') download(name, result.blob)
        else if (action === 'preview') {
          if (office && !officePreview) {
            const bytes = await result.blob.arrayBuffer()
            signal.throwIfAborted()
            try { setOfficePreview(officeText(new Uint8Array(bytes), ext)) }
            catch { setOfficePreview(t('pdfUnavailable')) }
          }
          signal.throwIfAborted()
          show(true)
        }
      }
    } catch (e) { if (!signal.aborted) report(e.message || t('fileUnavailable')) }
    finally { if (!signal.aborted) wait(false) }
  }
  const tile = useRef(null)
  useEffect(() => {
    if (!image) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); void act('thumbnail') }
    })
    observer.observe(tile.current)
    return () => observer.disconnect()
  }, [image])
  const previewTitle = t('previewFile') + ' ' + name
  return <div className="zs-delivery-item" ref={tile}>
    <div className="zs-delivery-row">
      <button type="button" className="zs-file-title" disabled={busy} title={name}
        aria-label={previewable ? previewTitle : t('saveFile') + ' ' + name}
        onClick={()=>act(previewable ? 'preview' : 'save')}>
        {image && content ? <img alt="" src={content.url}/> : <Icon size={19}/>}
        <span><strong>{name}</strong><small>{fileSizeText(file.size)}{previewable && <span>{t('previewFile')}</span>}</small></span>
      </button>
      {!hosted && <button type="button" title={t('folder')} aria-label={t('folder') + ' ' + name} disabled={busy}
        onClick={()=>act('folder')}><FolderOpen size={16}/></button>}
      <button type="button" title={t('saveFile')} aria-label={t('saveFile') + ' ' + name} disabled={busy}
        onClick={()=>act('save')}>{busy ? <LoaderCircle size={16}/> : <Download size={16}/>}</button>
    </div>
    {error && <div role="alert">{error}</div>}
    {preview && content && <Modal open className="zs-file-preview" title={name} closeLabel={t('close')} onClose={()=>show(false)}>
      {image ? <img alt={name} src={content.url}/> : text || office ? <pre>{office ? officePreview : content.text}</pre>
        : <object type="application/pdf" data={content.url} aria-label={name}>{t('pdfUnavailable')}</object>}
      <footer>{text && file.size > 262144 && <span>{t('textExcerpt')}</span>}{office && <span>{t('officeExcerpt')}</span>}
        <button type="button" onClick={()=>download(name, content.blob)}><Download size={15}/>{t('saveFile')}</button>
      </footer>
    </Modal>}
  </div>
}

/** Show deliverables where they were produced, scoped to the owning draft or hosted app and run. */
export function Artifacts({ id, run, files, hosted = false, t }) {
  const [busy, wait] = useState(false), [error, report] = useState('')
  const batch = useRef(null)
  useEffect(() => () => batch.current?.abort(), [id, run, hosted])
  if (!files?.length) return null
  const context = { id, run, hosted }
  async function saveAll() {
    const { signal } = batch.current = new AbortController()
    report(''); wait(true)
    try {
      const name = 'outputs-' + run.slice(0,8) + '.zip'
      if (hosted) {
        const blob = await call('GET', '/workflow-apps/' + id + '/runs/' + run + '/artifacts.zip', null, signal)
        signal.throwIfAborted()
        download(name, blob)
        return
      }
      const archive = Object.create(null), assigned = new Set()
      for (const file of files) {
        const raw = fileName(file).replace(/[:<>|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'') || 'file'
        let name = raw
        for (let i = 2; assigned.has(name.toLowerCase()); i++) name = i + '-' + raw
        assigned.add(name.toLowerCase())
        archive[name] = await read(context, file, signal)
      }
      signal.throwIfAborted()
      download(name, new Blob([zipSync(archive, { level:0 })], { type:'application/zip' }))
    } catch (e) { if (!signal.aborted) report(e.message || t('fileUnavailable')) }
    finally { if (!signal.aborted) wait(false) }
  }
  return <section className="zs-delivery" aria-label={t('generatedFiles')} onClick={event=>event.stopPropagation()}>
    <header><strong>{t('generatedFiles')} · {files.length}</strong>
      {files.length > 1 && <button type="button" disabled={busy} onClick={saveAll}>
        <FileArchive size={14}/>{t(busy ? 'loadingData' : 'saveAll')}</button>}
    </header>
    {error && <div role="alert">{error}</div>}
    {files.map(file=><FileRow key={run + '/' + (file.id ?? file.path)} context={context} file={file} t={t}/>)}
  </section>
}
