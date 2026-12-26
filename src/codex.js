// Codex: official app-server JSON-RPC `account/rateLimits/read`.
// https://learn.chatgpt.com/docs/app-server
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { log } from './store.js'
import { record } from './sync.js'

const TIMEOUT_MS = 30_000

/** Converts an app-server RateLimitSnapshot into windows. */
export function windowsFromRateLimits(snapshot) {
  const windows = []
  for (const w of [snapshot?.primary, snapshot?.secondary]) {
    if (!w || typeof w.usedPercent !== 'number') continue
    windows.push({
      minutes: Number.isInteger(w.windowDurationMins) ? w.windowDurationMins : null,
      used_percent: w.usedPercent,
      resets_at: Number.isInteger(w.resetsAt) ? w.resetsAt : null,
    })
  }
  return windows
}

/** Starts `codex app-server`, reads the rate limits and stops it. */
export function readCodexRateLimits(codexCommand = 'codex') {
  return new Promise((resolve, reject) => {
    const child = spawn(codexCommand, ['-s', 'read-only', '-a', 'never', 'app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      fn(value)
    }
    const timer = setTimeout(() => finish(reject, new Error('codex app-server did not answer in time')), TIMEOUT_MS)
    child.on('error', (err) => finish(reject, new Error(`could not start codex: ${err.message}`)))
    child.on('exit', (code) => finish(reject, new Error(`codex app-server exited (code ${code})`)))
    child.stdin.on('error', () => {})

    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`)
    const lines = readline.createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.id === 1) {
        if (msg.error) return finish(reject, new Error(`initialize failed: ${msg.error.message ?? 'unknown'}`))
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/rateLimits/read', params: null })
      } else if (msg.id === 2) {
        if (msg.error) return finish(reject, new Error(msg.error.message ?? 'account/rateLimits/read failed'))
        finish(resolve, msg.result?.rateLimits ?? null)
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'even-usage-widget', version: '0.1.0' } } })
  })
}

/** Entry point of `codex`: reads Codex usage and sends it (blocking). */
export async function syncCodex(config, { quiet = false, force = false } = {}) {
  try {
    const snapshot = await readCodexRateLimits(config?.codex?.command || 'codex')
    const windows = windowsFromRateLimits(snapshot)
    if (windows.length === 0) {
      if (!quiet) console.log('Codex returned no usage windows (is Codex signed in with a ChatGPT account?).')
      return { windows }
    }
    const decision = await record('codex', windows, { background: false, force })
    return { windows, decision }
  } catch (err) {
    log(`codex: ${err?.message ?? err}`)
    throw err
  }
}
