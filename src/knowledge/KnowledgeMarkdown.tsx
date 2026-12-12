/** Knowledge Markdown with authenticated, inline raster assets. */
import { useEffect, useMemo, useState } from 'react'
import { MarkdownText } from '../controls.jsx'
import { ASSET, type Translate } from './KnowledgeForms.tsx'

/** Render segment Markdown without loading authored external images.
 * @param props - Source, authorized image loader, optional temporary assets and localized labels.
 * @returns Rendered Markdown and image failure feedback.
 */
export function KnowledgeMarkdown({ content, image, previews, t }: {
  content: string
  image: (id: string) => Promise<string>
  previews?: Record<string, string> | undefined
  t: Translate
}) {
  const ids = useMemo(() => [...new Set([...content.matchAll(ASSET)].map(match => match[1] as string))], [content])
  const [loaded, setLoaded] = useState<{ source: typeof image; urls: Record<string, string>; failed: boolean }>(
    { source: image, urls: {}, failed: false },
  )
  useEffect(() => {
    let active = true
    setLoaded({ source: image, urls: {}, failed: false })
    if (!previews) for (const id of ids) {
      void image(id).then((url) => {
        if (active) setLoaded(current => ({ ...current, urls: { ...current.urls, [id]: url } }))
      }).catch(() => { if (active) setLoaded(current => ({ ...current, failed: true })) })
    }
    return () => { active = false }
  }, [ids, image, previews])
  const urls = previews ?? (loaded.source === image ? loaded.urls : {})
  return <>
    <MarkdownText text={content} labels={{ code: { copyLabel: t('copyCode'), copiedLabel: t('copiedCode') }, footnotes: t('footnotes') }}
      pathImages={{ allowRemote: false, resolve: value => value.startsWith('asset://') ? urls[value.slice(8)] : undefined }} />
    {loaded.failed && <small role="status">{t('imageUnavailable')}</small>}
  </>
}
