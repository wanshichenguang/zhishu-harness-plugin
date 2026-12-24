/** Shared switch order and defaults. No host or schema dependencies in the editor. */
export const sandboxTools = { terminal:true, edit:true, view_image:true, read_file:false, team:false } as const
type AgentTool = keyof typeof sandboxTools
export const agentToolKeys = Object.keys(sandboxTools) as AgentTool[]

/**
 * Resolve editor drafts and admitted workflows without materializing skill-dependent overrides.
 * @param settings - explicit per-node settings, possibly incomplete during editing.
 * @param localSkills - selected skill count on this computer; omit for a platform sandbox.
 * @returns a fresh effective switch map.
 */
export function resolveAgentTools(settings?: Partial<Record<AgentTool, unknown>>, localSkills?: number) {
  const enabled: Record<AgentTool, boolean> = { ...sandboxTools }
  if (localSkills !== undefined) {
    enabled.terminal = localSkills > 0
    enabled.read_file = localSkills > 0
  }
  for (const key of agentToolKeys) {
    const value = settings?.[key]
    if (typeof value === 'boolean') enabled[key] = value
  }
  return enabled
}
