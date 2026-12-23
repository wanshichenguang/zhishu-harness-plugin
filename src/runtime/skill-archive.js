import { unzipSync } from 'fflate'
import { PlatformError } from './errors.ts'
import { base64Length, marketSkillZipLimit, skillEntryLimit, skillExpandedLimit,
  skillFileLimit, skillManifestLimit, skillZipLimit } from '../skill-limits.js'

function fail(message) { throw new PlatformError(422, message) }

export function decodeSkillData(data, limit, tooLarge) {
  if (typeof data !== 'string' || data.length % 4) fail('技能文件编码无效')
  // The last base64 quartet can represent 1–3 bytes, so check the byte count too.
  if (data.length > base64Length(limit)) fail(tooLarge)
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > limit) fail(tooLarge)
  if (bytes.toString('base64') !== data) fail('技能文件编码无效')
  return bytes
}

export function readSkillArchive(zip, { manifestOnly = false } = {}) {
  const bytes = manifestOnly
    ? decodeSkillData(zip, skillZipLimit, '技能 ZIP 不能超过 5 MiB')
    : decodeSkillData(zip, marketSkillZipLimit, '技能 ZIP 不能超过 12 MiB')
  const seen = new Set()
  let total = 0
  let manifest
  let files
  try {
    files = unzipSync(bytes, { filter(entry) {
      const name = entry.name.replace(/\/$/, '')
      const key = name.toLowerCase()
      total += entry.originalSize
      if (seen.size >= skillEntryLimit) fail('技能 ZIP 不能超过 100 项')
      if (total > skillExpandedLimit) fail('技能 ZIP 解压总量不能超过 10 MiB')
      if (entry.originalSize > skillFileLimit) fail('技能 ZIP 解压后单文件不能超过 5 MiB')
      if ((entry.compression === 0 && entry.size !== entry.originalSize) || name.length > 240 ||
          seen.has(key) || name.split('/').some(p => !p || /[. ]$|[\\:\0]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) fail('技能压缩包格式无效')
      seen.add(key)
      if (entry.name.endsWith('/')) return false
      if (/(^|\/)skill\.md$/i.test(name)) {
        if (manifest || entry.originalSize > skillManifestLimit) fail('技能包应包含一份不超过 500 KB 的 SKILL.md')
        manifest = name
      }
      return !manifestOnly || name === manifest
    } })
  } catch (error) {
    if (error instanceof PlatformError) throw error
    fail('技能 ZIP 文件无效或已损坏')
  }
  if (!manifest) fail('ZIP 中没有 SKILL.md')
  return { files, manifest }
}
