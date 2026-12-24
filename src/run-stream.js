import { createParser } from 'eventsource-parser'

// Both streams send heartbeats. Release a stalled subscription before retrying it.
export async function readEvents(open, signal, receive, flush) {
  const idle = new AbortController()
  const connection = AbortSignal.any([signal, idle.signal])
  let timer
  function heartbeat() {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), 45000)
  }
  const parser = createParser({ onEvent: ({event, data}) => receive(event, JSON.parse(data)) })
  try {
    heartbeat()
    const body = await open(connection)
    for await (const chunk of body.pipeThrough(new TextDecoderStream(), {signal:connection})) {
      if (signal.aborted) return
      heartbeat()
      parser.feed(chunk)
      if (flush()) return
    }
  } finally {
    clearTimeout(timer)
    idle.abort()
  }
}

/** Closing the panel cancels both the subscription and any pending reconnect. */
export function reconnectAfter(ms, signal) {
  return new Promise(resolve => {
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal.aborted) done()
    else signal.addEventListener('abort', done, {once:true})
  })
}
