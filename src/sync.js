// Decides when to send usage to the server, and sends it.
//
// Rules (per agent):
// - Send when the values changed (whole percent, reset time or window length),
//   but at most once every MIN_INTERVAL. A change that arrives sooner is sent
//   when the interval has passed.
// - Even without a change, send once every HEARTBEAT so the widget can show
//   that the data is still current.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { log, readConfig, readState, writeState } from './store.js'

export const MIN_INTERVAL = 5 * 60
export const HEARTBEAT = 30 * 60
const RETRY_AFTER = 60
const REQUEST_TIMEOUT_MS = 10_000

const nowSec = () => Math.floor(Date.now() / 1000)

/** Values that matter for display; small fluctuations below 1% are ignored. */
export function fingerprint(windows) {
  return JSON.stringify(
    [...windows]
      .map((w) => [w.minutes ?? null, Math.round(w.used_percent), w.resets_at ?? null])
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
  )
}

/**
 * @returns {{action: 'skip'} | {action: 'send'} | {action: 'wait', until: number}}
 */
export function decide(agentState, windows, now) {
  const last = agentState?.lastSent
  const changed = !last || last.fingerprint !== fingerprint(windows)
  if (agentState?.lastAttemptAt && now - agentState.lastAttemptAt < RETRY_AFTER && agentState.lastError) {
    return { action: 'wait', until: agentState.lastAttemptAt + RETRY_AFTER }
  }
  if (!last) return { action: 'send' }
  if (changed) {
    const due = last.at + MIN_INTERVAL
    return now >= due ? { action: 'send' } : { action: 'wait', until: due }
  }
  return now >= last.at + HEARTBEAT ? { action: 'send' } : { action: 'skip' }
}

export async function postUsage(config, agent, windows) {
  const res = await fetch(`${config.server}/v1/usage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: config.key, agent, windows }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.json()).error ?? ''
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP ${res.status}${detail ? ` (${detail})` : ''}`)
  }
}

/** Sends the pending values of one agent now. Returns true on success. */
export async function sendPending(agent) {
  const config = readConfig()
  if (!config?.key) return false
  const state = readState()
  const agentState = state[agent] ?? {}
  const pending = agentState.pending
  if (!pending) return false
  const now = nowSec()
  try {
    await postUsage(config, agent, pending.windows)
    const fresh = readState()
    fresh[agent] = {
      ...fresh[agent],
      lastSent: { at: now, fingerprint: fingerprint(pending.windows), windows: pending.windows },
      lastAttemptAt: now,
      lastError: null,
      waiterUntil: null,
    }
    // Keep newer pending values that arrived while sending.
    if (fresh[agent].pending && fresh[agent].pending.at <= pending.at) delete fresh[agent].pending
    writeState(fresh)
    log(`${agent}: sent ${fingerprint(pending.windows)}`)
    return true
  } catch (err) {
    const fresh = readState()
    fresh[agent] = { ...fresh[agent], lastAttemptAt: now, lastError: String(err?.message ?? err), waiterUntil: null }
    writeState(fresh)
    log(`${agent}: send failed: ${err?.message ?? err}`)
    return false
  }
}

const CLI_PATH = fileURLToPath(new URL('./cli.js', import.meta.url))

/** Runs `flush <agent> <delay>` in the background, detached from the caller. */
function spawnFlush(agent, delaySeconds) {
  const child = spawn(process.execPath, [CLI_PATH, 'flush', agent, String(Math.max(0, delaySeconds))], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
}

/**
 * Records new values and sends them according to the rules.
 * background=true never blocks on the network (used by the status line).
 */
export async function record(agent, windows, { background }) {
  const now = nowSec()
  const state = readState()
  const agentState = state[agent] ?? {}
  const decision = decide(agentState, windows, now)
  if (decision.action === 'skip') return decision

  state[agent] = { ...agentState, pending: { at: now, windows } }

  if (decision.action === 'wait') {
    // One waiter per agent is enough: it sends whatever is pending when it wakes up.
    if (!agentState.waiterUntil || agentState.waiterUntil < now) {
      state[agent].waiterUntil = decision.until
      writeState(state)
      spawnFlush(agent, decision.until - now)
    } else {
      writeState(state)
    }
    return decision
  }

  writeState(state)
  if (background) {
    state[agent].waiterUntil = now
    writeState(state)
    spawnFlush(agent, 0)
    return decision
  }
  await sendPending(agent)
  return decision
}

/** Entry point of `flush <agent> <delay>`. */
export async function flush(agent, delaySeconds) {
  if (delaySeconds > 0) await new Promise((r) => setTimeout(r, delaySeconds * 1000))
  await sendPending(agent)
}
