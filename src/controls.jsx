import { useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, X, Plus } from 'lucide-react'
import MarkdownIt from 'markdown-it'

export { Plus as IconPlusOutlineRegular }
export const Input = props => <input {...props} />
export const Button = ({ variant, size, icon, children, ...props }) =>
  <button {...props} className={variant === 'primary' ? 'zs-primary' : undefined}>{icon}{children}</button>
export function fileSizeText(bytes) {
  const unit = Math.max(0, Math.min(4, Math.floor(Math.log2(bytes || 1) / 10)))
  return Number((bytes / 1024 ** unit).toFixed(1)) + ' ' + ['B','KB','MB','GB','TB'][unit]
}
export const InlineNotice = ({ children }) => <div role="alert">{children}</div>
export const EmptyState = ({ title, description, primaryAction }) =>
  <div className="zs-empty"><strong>{title}</strong><p>{description}</p>{primaryAction}</div>
export function PageShell({ title, description, actions, toolbar, back, children }) {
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
  return <dialog ref={ref} className={className} onCancel={event => { event.preventDefault(); onClose() }}>
    {open && <><div className="zs-row"><h2>{title}</h2><button title={closeLabel} aria-label={closeLabel}
      onClick={onClose}><X size={15}/></button></div>{children}</>}
  </dialog>
}
export function Menu({ anchor, open, onClose, children }) {
  const trigger = useRef(null), menu = useRef(null)
  useLayoutEffect(() => {
    if (!open) return
    const rect = trigger.current.getBoundingClientRect()
    const el = menu.current
    el.style.left = Math.max(8, rect.right - el.offsetWidth) + 'px'
    el.style.top = Math.max(8, rect.bottom + el.offsetHeight < innerHeight ? rect.bottom : rect.top - el.offsetHeight) + 'px'
    const dismiss = e => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !el.contains(e.target) && !trigger.current.contains(e.target)) onClose()
    }
    const events = ['pointerdown', 'keydown', 'scroll', 'resize']
    for (const event of events) window.addEventListener(event, dismiss, true)
    return () => { for (const event of events) window.removeEventListener(event, dismiss, true) }
  }, [open, onClose])
  return <><span ref={trigger}>{anchor}</span>{open && createPortal(
    <div className="zs-menu" ref={menu} role="menu">{children}</div>, document.body)}</>
}
export const MenuItemButton = ({ danger, disabled, onSelect, children }) =>
  <button type="button" role="menuitem" disabled={disabled} data-danger={danger} onClick={onSelect}>{children}</button>

export function MarkdownText({ text, pathImages, evidence, selectSource }) {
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
