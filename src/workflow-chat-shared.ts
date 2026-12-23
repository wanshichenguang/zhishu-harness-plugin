/** Shared with platform/frontend/src/WorkflowApp.tsx. Checked by check:platform. */
export function followLiveContent(viewport: HTMLElement) {
  const content = viewport.firstElementChild
  if (!content) return
  let pinned = true
  let previousTop = viewport.scrollTop
  const onScroll = () => {
    const top = viewport.scrollTop
    if (viewport.scrollHeight - viewport.clientHeight - top <= 8) pinned = true
    else if (top < previousTop) pinned = false
    previousTop = top
  }
  const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) pinned = false }
  const onInspect = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('summary')) pinned = false
  }
  const follow = () => {
    if (viewport.scrollTop < previousTop) onScroll()
    if (pinned && viewport.clientHeight) {
      viewport.scrollTop = viewport.scrollHeight
      previousTop = viewport.scrollTop
    }
  }
  const observer = new ResizeObserver(follow)
  observer.observe(content)
  observer.observe(viewport)
  viewport.addEventListener('scroll', onScroll)
  viewport.addEventListener('wheel', onWheel, { passive: true })
  viewport.addEventListener('click', onInspect)
  follow()
  return () => {
    observer.disconnect()
    viewport.removeEventListener('scroll', onScroll)
    viewport.removeEventListener('wheel', onWheel)
    viewport.removeEventListener('click', onInspect)
  }
}

export function toolOutput(raw: string): string {
  const decode = (text: string) => {
    try { return JSON.parse(text) } catch { return text }
  }
  const prettyValue = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  const value = decode(raw)
  if (Array.isArray(value?.content)) {
    return value.content.map((part: { type?: string; text?: string } | null) =>
      part?.type === 'text' && typeof part.text === 'string' ? prettyValue(decode(part.text)) : prettyValue(part)).join('\n')
  }
  return prettyValue(value)
}
