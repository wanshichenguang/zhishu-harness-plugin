/** Only user-facing validation failures cross the studio route. */
export class PlatformError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message) }
}
