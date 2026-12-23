/** Shared by the resource form and the MCP client. Resource definitions use milliseconds. */
export const defaultMcpTimeoutMs = 180_000
export const maxMcpTimeoutMs = 3_600_000

/** Local overrides belong to the installed version, not its signed definition. */
export function mcpTimeoutMs(server, resource) {
  return resource?.mcpTimeoutMs ?? server.timeoutMs ?? defaultMcpTimeoutMs
}
