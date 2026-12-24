import type { KnowledgeApi, KnowledgeFile } from './knowledge-api.ts'

const finished = new Set(['available', 'error', 'disabled', 'archived', 'paused'])

/** Read a whole upload after the last POST, without treating a partial page as completion. */
export async function readUploadBatch(api: Pick<KnowledgeApi, 'documents'>, id: string, batch: string, active: () => boolean) {
  const files = new Map<string, KnowledgeFile>()
  let total = 0
  for (let page = 1; active(); page++) {
    const result = await api.documents(id, { page, batch })
    total = result.total
    const before = files.size
    for (const file of result.items) files.set(file.id, file)
    if (files.size >= total || before === files.size) break
  }
  const items = [...files.values()]
  return { items, complete: items.length === total && items.every(file => finished.has(file.display_status)) }
}
