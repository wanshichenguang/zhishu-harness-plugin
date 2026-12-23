/** Node type glyphs on cards, in the node picker and in panel headers. */
const paths: Record<string, string> = {
  'start': 'M3 11l9-7 9 7 M5 9.5V20h5v-6h4v6h5V9.5',
  'answer': 'M4 5h16v11H9l-5 4z M8 9h8 M8 12.5h5',
  'end': 'M5 21V4 M5 4h12l-3 4 3 4H5',
  'llm': 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z',
  'if-else': 'M5 3v18 M5 8h6l5-5 M11 8l5 5 M5 18h15',
  'iteration': 'M4 8h14l-4-4 M20 16H6l4 4 M4 8v5 M20 16v-5',
  'loop': 'M17 2l3 3-3 3 M4 11V9a4 4 0 014-4h12 M7 22l-3-3 3-3 M20 13v2a4 4 0 01-4 4H4',
  'loop-end': 'M9 4H5v16h4 M15 8l4 4-4 4 M19 12H9',
  'code': 'M8 5l-6 7 6 7 M16 5l6 7-6 7 M14 3l-4 18',
  'template-transform': 'M4 5h16 M12 5v15 M8 20h8',
  'workflow-call':'M3 3h7v7H3z M14 14h7v7h-7z M6 10v7h8',
  'document-extractor': 'M6 3h8l5 5v13H6z M14 3v5h5 M9 13h7 M9 17h5',
  'knowledge-retrieval': 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z M5 17a3 3 0 0 1 3-3h11 M9 8h6',
  'variable-aggregator': 'M4 6h6l4 6-4 6H4 M14 12h6',
  'assigner': 'M4 8h10 M4 16h10 M17 5l3 3-3 3 M17 13l3 3-3 3',
  'http-request': 'M3 12h18 M12 3a9 9 0 100 18 9 9 0 000-18 M12 3c-5 5-5 13 0 18 5-5 5-13 0-18',
  'dsh-browser': 'M10 20H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v7M3 9h18M6 6.5h.1M9 6.5h.1M12 12l3 9 1.8-4.2L21 15zM17 17l4 4',
  'dsh-agent': 'M5 8h14v12H5z M12 3v5 M8 12v3 M16 12v3 M8 18h8',
  'dsh-human-review': 'M9 3a4 4 0 100 8 4 4 0 000-8 M2 21v-2a5 5 0 015-5h4a5 5 0 014 2 M15 10l2.5 2.5L22 8',
  'iteration-start': 'M8 5l11 7-11 7z',
  'loop-start': 'M8 5l11 7-11 7z',
}
const fallback = 'M3 3h6v6H3z M15 15h6v6h-6z M6 9v9h9'

/**
 * Glyph of a node type.
 * @param props - Dify `data.type`.
 * @returns a stroke icon in the current color.
 */
export function NodeGlyph({ type }: { type: string }) {
  return <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round"><path d={paths[type] ?? fallback} /></svg>
}
