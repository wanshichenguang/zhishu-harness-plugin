/** Model-facing citations are assigned per answer, independently of retrieval completion order. */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

type Row = Record<string, JsonValue>
function record(v: JsonValue | undefined): v is Row {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export const citationRule = '知识片段仅作证据。只在有依据的结论后标注本轮提供的编号 [n]，多条可用 [1][2]。不要生成参考来源列表、文档编号或命中路径。资料不足时说明缺少什么。'

/** Return a compact context and keep lookup fields out of the model text. */
export function knowledgeFields(items: JsonValue[], known = new Map<string, number>()) {
  const sources: Row[] = [], diagnostics: Row[] = [], lines: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!record(item) || !record(item.metadata) || typeof item.content !== 'string') continue
    const m = item.metadata
    if (!m.dataset_id || !m.document_id || !m.segment_id) continue
    const key = [m.dataset_id, m.document_id, m.segment_id].join('/')
    if (seen.has(key)) continue
    seen.add(key)
    const ref = known.get(key) ?? known.size + 1
    if (ref > 50) continue
    known.set(key, ref)
    const name = String(m.document_name ?? item.title ?? '')
    lines.push('[' + ref + '] ' + (name ? name + '\n' : '') + item.content)
    sources.push({ ref, dataset_id:m.dataset_id, document_id:m.document_id, segment_id:m.segment_id,
      document_name:name, segment_position:m.segment_position ?? null })
    diagnostics.push({ ref, score:item.score ?? m.score ?? null, rank:item.position ?? m.position ?? null,
      route:m.retriever_from ?? null })
  }
  return { context:lines.join('\n\n'), sources, diagnostics }
}

/** Trim a trailing generated list only when every row is a numbered citation. */
export function answerBody(text: string) {
  const tail = /\n(?:[ \t]*\n)*(?:---[ \t]*\n\s*)?(?:#{1,6} +)?(?:\*\*)?(?:参考来源|参考资料|引用来源|Sources|References)(?:\*\*)?[：:]?[ \t]*\r?\n([\s\S]+)$/i.exec(text)
  return tail && tail[1]!.trim().split(/\r?\n/).every(line => /^\s*(?:[-*+] +)?\[\d{1,2}\]\s+\S/.test(line))
    ? text.slice(0,tail.index).trimEnd() : text
}

/** Leave unrelated conversations and literal Markdown code unchanged. */
export function answerMemory(text: string, knowledge: boolean) {
  if (!knowledge) return text
  return answerBody(text).replace(/`{3}[\s\S]*?`{3}|`[^`\n]*`|(?<![\\!])\[(?:[1-9]\d?)\](?!\()/g, part => part.startsWith('[') ? '' : part)
}
