const MiB = 1024 * 1024
export const skillZipLimit = 5 * MiB
export const skillFileLimit = 5 * MiB
export const skillExpandedLimit = 10 * MiB
export const skillEntryLimit = 100
export const skillManifestLimit = 500_000
// The marketplace normalizes uploads into uncompressed ZIPs with entry headers.
export const marketSkillZipLimit = 12 * MiB
export const base64Length = bytes => Math.ceil(bytes / 3) * 4
