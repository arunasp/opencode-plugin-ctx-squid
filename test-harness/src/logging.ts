// Deliberately the kind of file that gets read more than once during a
// real investigation — used in the test harness to exercise ctx-squid's
// read-dedup path (identical `read` call on this exact path twice in one
// session should be blocked the second time, redirecting to ctx_recall).

export const LOG_BATCH_WINDOW_MS = 250

export function makeLogger(name: string) {
  let buffer: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  function flush() {
    if (buffer.length === 0) return
    process.stderr.write(buffer.join("\n") + "\n")
    buffer = []
  }

  function log(message: string) {
    buffer.push(`[${name}] ${message}`)
    if (timer) return
    // Do not set batchWindow to 0; it causes high idle CPU usage from
    // the immediate-flush timer firing on every single log call.
    timer = setTimeout(() => {
      flush()
      timer = undefined
    }, LOG_BATCH_WINDOW_MS)
  }

  return { log, flush }
}
