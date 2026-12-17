import { unzipSync } from 'fflate'

/** Extract a bounded view of Office content without loading embedded objects or following links.
 * @param bytes - Original document bytes.
 * @param ext - Lowercase extension without the dot.
 * @returns Paragraphs, slide text or tab-separated rows using cached cell values.
 */
export function officeText(bytes: Uint8Array, ext: string): string {
  const part = ext === 'docx' ? /^word\/document\.xml$/ : ext === 'pptx'
    ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/
  let budget = 8 * 1024 * 1024
  let count = 0
  const entries = unzipSync(bytes, { filter(entry) {
    if (!part.test(entry.name)) return false
    budget -= entry.originalSize
    if (budget < 0 || ++count > 100) throw Error()
    return true
  } })
  const decoder = new TextDecoder()
  const xml = (path: string) => {
    const text = decoder.decode(entries[path])
    if (/<!DOCTYPE/i.test(text)) throw Error()
    const doc = new DOMParser().parseFromString(text, 'application/xml')
    if (doc.querySelector('parsererror')) throw Error()
    return doc
  }
  const nodes = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name))
  const content = (el: Element) => nodes(el, 't').map(node => node.textContent).join('')
  const dictionary = 'xl/sharedStrings.xml'
  const strings = entries[dictionary] ? nodes(xml(dictionary), 'si').map(content) : []
  const lines: string[] = []
  let remaining = 262144
  for (const name of Object.keys(entries).filter(name => name !== dictionary).sort((a,b) => a.localeCompare(b, 'en', { numeric:true }))) {
    const paragraphs = nodes(xml(name), ext === 'xlsx' ? 'row' : 'p')
    if (lines.length) lines.push('')
    for (const paragraph of paragraphs) {
      let line = ''
      if (ext !== 'xlsx') line = content(paragraph)
      else {
        const cells: string[] = []
        for (const cell of nodes(paragraph, 'c')) {
          const type = cell.getAttribute('t')
          const value = nodes(cell, 'v')[0]?.textContent ?? ''
          const text = type === 's' ? strings[Number(value)] ?? '' : type === 'inlineStr' ? content(cell) : value
          const ref = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0]
          const index = ref ? [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length
          if (index < 16384) cells[index] = text.slice(0,remaining)
          remaining -= text.length
          if (remaining <= 0) break
        }
        line = cells.join('\t')
      }
      remaining -= ext === 'xlsx' ? line.split('\t').length : line.length + 1
      lines.push(line)
      if (remaining <= 0) return lines.join('\n').slice(0,262144) + '\n…'
    }
  }
  const output = lines.join('\n').trim()
  if (!output) throw Error()
  return output
}
