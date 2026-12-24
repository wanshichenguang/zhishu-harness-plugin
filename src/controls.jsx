import { useRef, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, X, Plus, Ellipsis } from 'lucide-react'
import MarkdownIt from 'markdown-it'

export { Plus as IconPlusOutlineRegular }
/** @param {import('react').InputHTMLAttributes<HTMLInputElement>} props */
export const Input = props => <input {...props} />
/** @param {import('react').ButtonHTMLAttributes<HTMLButtonElement> & { variant?:string, size?:string, icon?:import('react').ReactNode }} props */
export const Button = ({ variant, size, icon=null, children, ...props }) =>
  <button {...props} className={variant === 'primary' ? 'zs-primary' : undefined}>{icon}{children}</button>
export function fileSizeText(bytes) {
  const unit = Math.max(0, Math.min(4, Math.floor(Math.log2(bytes || 1) / 10)))
  return Number((bytes / 1024 ** unit).toFixed(1)) + ' ' + ['B','KB','MB','GB','TB'][unit]
}
export const InlineNotice = ({ children }) => <div role="alert">{children}</div>
/** @param {{ title:string,description?:string,primaryAction?:import('react').ReactNode }} props */
export const EmptyState = ({ title, description=null, primaryAction=null }) =>
  <div className="zs-empty"><strong>{title}</strong><p>{description}</p>{primaryAction}</div>
/** @param {{ title:string,description?:string,actions?:import('react').ReactNode,toolbar?:import('react').ReactNode,back?:{label:string,onClick:()=>void},children:import('react').ReactNode }} props */
export function PageShell({ title, description=null, actions=null, toolbar=null, back=null, children }) {
  return <div className="zs-page">
    <div className="zs-row">
      {back && <button title={back.label} aria-label={back.label} onClick={back.onClick}><ArrowLeft size={16}/></button>}
      <h2>{title}</h2>{actions}
    </div>
    {description && <p>{description}</p>}
    {toolbar}{children}
  </div>
}
export function Modal({ open, title, closeLabel, onClose, children, className }) {
  const ref = useRef(null)
  useEffect(() => {
    if (open) ref.current.showModal()
    else ref.current.close()
  }, [open])
  return <dialog ref={ref} className={className} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}>
    {open && <><div className="zs-row"><h2>{title}</h2><button title={closeLabel} aria-label={closeLabel}
      onClick={onClose}><X size={15}/></button></div>{children}</>}
  </dialog>
}
export function Menu({ anchor, open, onClose, children }) {
  const trigger = useRef(null), menu = useRef(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    if (!open) return
    const rect = trigger.current.getBoundingClientRect()
    const el = menu.current
    const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight
    const below = height - rect.bottom - 12, above = rect.top - 12
    const up = below < el.offsetHeight && above > below
    const clamp = (value, max) => Math.max(8, Math.min(value, max - 8))
    el.style.maxHeight = Math.min(height - 16, Math.max(96, up ? above : below)) + 'px'
    el.style.left = clamp(rect.right - el.offsetWidth, width - el.offsetWidth) + 'px'
    el.style.top = clamp(up ? rect.top - el.offsetHeight - 4 : rect.bottom + 4, height - el.offsetHeight) + 'px'
    const items = () => Array.from(el.querySelectorAll('[role=menuitem]:enabled'))
    items()[0]?.focus({preventScroll:true})
    const dismiss = e => {
      if (e.type === 'keydown') {
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault()
          const all = items(), index = all.indexOf(document.activeElement)
          const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : index + (e.key === 'ArrowDown' ? 1 : -1)
          all[(next + all.length) % all.length]?.focus()
          return
        }
        if (e.key !== 'Escape' && e.key !== 'Tab') return
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation() }
        trigger.current.querySelector('button')?.focus({preventScroll:true})
      } else if (e.target instanceof Node && (el.contains(e.target) || trigger.current.contains(e.target))) return
      close.current()
    }
    const events = ['pointerdown', 'keydown', 'scroll', 'resize']
    for (const event of events) window.addEventListener(event, dismiss, true)
    return () => { for (const event of events) window.removeEventListener(event, dismiss, true) }
  }, [open])
  return <><span ref={trigger}>{anchor}</span>{open && createPortal(
    <div className="zs-menu" ref={menu} role="menu" onClick={e=>{
      if (!e.target.closest('[role=menuitem]')) return
      trigger.current.querySelector('button')?.focus({preventScroll:true})
      onClose()
    }}>{children}</div>, document.body)}</>
}

export function CardMenu({label, disabled, children}) {
  const [open,toggle] = useState(false)
  return <div className="zs-card-menu"><Menu open={open} onClose={()=>toggle(false)} anchor={
    <button type="button" disabled={disabled} title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open}
      onClick={()=>toggle(!open)} onKeyDown={event=>{
        if(event.key==='ArrowDown'){event.preventDefault();toggle(true)}
      }}><Ellipsis size={18}/></button>
  }>{children}</Menu></div>
}
export const MenuItemButton = ({ danger=false, disabled, onSelect, children }) =>
  <button type="button" role="menuitem" disabled={disabled} data-danger={danger} onClick={onSelect}>{children}</button>

/** @param {{text:string,pathImages?:{resolve:(path:string)=>string|undefined},evidence?:{items:{ref:number}[]},selectSource?:(ref:number)=>void}} props */
export function MarkdownText({ text, pathImages=null, evidence=null, selectSource=null }) {
  const html = useMemo(() => {
    const md = new MarkdownIt({ html: false })
    let inLink = false
    if (evidence) {
      const refs = new Set(evidence.items.map(item => item.ref))
      md.renderer.rules.link_close = (tokens, i, options, env, renderer) => {
        inLink = false
        return renderer.renderToken(tokens, i, options)
      }
      md.renderer.rules.text = (tokens, i) => {
        const value = md.utils.escapeHtml(tokens[i].content)
        if (inLink) return value
        return value.replace(/\[([1-9]\d?)\]/g,(label,n)=>refs.has(Number(n))
          ? '<button type="button" class="zs-cite" data-ref="'+n+'">'+label+'</button>' : label)
      }
    }
    md.renderer.rules.image = (tokens, i) => {
      const raw = tokens[i].attrGet('src') || ''
      const src = pathImages ? pathImages.resolve(raw) : raw
      const alt = md.utils.escapeHtml(tokens[i].content)
      if (!pathImages && /^https:\/\//i.test(src)) return '<img loading="lazy" referrerpolicy="no-referrer" alt="'+alt+'" src="'+md.utils.escapeHtml(src)+'">'
      return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src)
        ? '<img alt="' + alt + '" src="' + src + '">' : alt
    }
    md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
      if (evidence) inLink = true
      const href = tokens[i].attrGet('href')
      if (!/^https?:\/\//i.test(href)) tokens[i].attrSet('href', '#')
      tokens[i].attrSet('rel', 'noopener noreferrer')
      tokens[i].attrSet('target', '_blank')
      return renderer.renderToken(tokens, i, options)
    }
    return md.render(text)
  }, [text, pathImages, evidence])
  return <div className="zs-markdown" onClick={event=>{
    if(event.target.dataset.ref) selectSource?.(Number(event.target.dataset.ref))
  }} dangerouslySetInnerHTML={{ __html: html }}/>
}
