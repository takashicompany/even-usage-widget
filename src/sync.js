// Decides when to send usage to the server, and sends it.
//
// Rules (per agent):
// - Send when the values changed (whole percent, reset time or window length),
//   but at most once every MIN_INTERVAL. A change that arrives sooner is sent
//   when the interval has passed.
// - Nothing is sent while the values stay the same (no periodic resend), to keep
//   traffic and server writes low.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { log, readConfig, readState, writeState } from './store.js'

export const MIN_INTERVAL = 5 * 60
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

/** Reset times within this many seconds of each other belong to the same window period. */
export const SAME_RESET_TOLERANCE = 10 * 60

/** Which of two values of the same window is newer: 1 if b, -1 if a. */
function newer(a, b) {
  const ra = a.resets_at
  const rb = b.resets_at
  if (ra != null && rb != null && Math.abs(ra - rb) > SAME_RESET_TOLERANCE) return rb > ra ? 1 : -1
  // Same period: usage only goes up within a period.
  if (b.used_percent !== a.used_percent) return b.used_percent > a.used_percent ? 1 : -1
  return (rb ?? 0) > (ra ?? 0) ? 1 : -1
}

/**
 * Merges newly read windows with the values already known.
 * Several Claude Code sessions report the values they last received, so an idle
 * session keeps sending older values. Per window (by length):
 * - a later reset time wins (a newer period),
 * - with the same reset time, the higher percent wins (usage only goes up),
 * - a value whose reset time has passed is expired: it counts as 0% with an unknown reset time.
 */
export function mergeWindows(known, incoming, now) {
  const byMinutes = new Map()
  for (const w of [...(known ?? []), ...incoming]) {
    const key = w.minutes ?? null
    const current = byMinutes.get(key)
    byMinutes.set(key, current && newer(current, w) < 0 ? current : w)
  }
  return [...byMinutes.values()].map((w) =>
    w.resets_at != null && w.resets_at <= now ? { minutes: w.minutes, used_percent: 0, resets_at: null } : w,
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
  return { action: 'skip' }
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
    if (pending.force) {
      await forceSend(agent, pending.windows)
      return true
    }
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
export async function record(agent, incoming, { background, force = false }) {
  const now = nowSec()
  const state = readState()
  const agentState = state[agent] ?? {}
  if (force) {
    // Authoritative current values: skip merging with known (possibly stale)
    // values and skip throttling; forceSend bypasses the server-side merge
    // that keeps the higher percent. Identical values sent moments ago are
    // skipped so a forced status line does not reset and resend every time;
    // after MIN_INTERVAL they are sent again in case another session has
    // overwritten the server with a stale higher value meanwhile.
    const last = agentState.lastSent
    if (last?.fingerprint === fingerprint(incoming) && now - last.at < MIN_INTERVAL && !agentState.pending) {
      return { action: 'skip' }
    }
    if (!background) {
      await forceSend(agent, incoming)
      return { action: 'send', force: true }
    }
    state[agent] = { ...agentState, pending: { at: now, windows: incoming, force: true }, waiterUntil: now }
    writeState(state)
    spawnFlush(agent, 0)
    return { action: 'send', force: true }
  }
  const known = agentState.pending?.windows ?? agentState.lastSent?.windows
  const windows = mergeWindows(known, incoming, now)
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

async function postJson(config, path, body) {
  const res = await fetch(`${config.server}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${path}`)
  return res.json().catch(() => ({}))
}

/**
 * Force-sends authoritative current values for one agent.
 * The server merge keeps the higher percent within a period, so a lower
 * current value can only land after clearing the stored windows via
 * /v1/reset. That endpoint clears every agent (history is kept), so the
 * other agents' stored windows are read first and sent back unchanged.
 */
export async function forceSend(agent, windows) {
  const config = readConfig()
  if (!config?.key) throw new Error('not set up')
  let others = {}
  try {
    const res = await fetch(`${config.server}/v1/history?key=${config.key}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.ok) {
      const data = await res.json()
      for (const [name, info] of Object.entries(data.agents ?? {})) {
        if (name !== agent && Array.isArray(info.windows) && info.windows.length > 0) others[name] = info.windows
      }
    }
  } catch {
    /* proceed without preserving; other agents resend on their own schedule */
  }
  await postJson(config, '/v1/reset', { key: config.key })
  await postUsage(config, agent, windows)
  for (const [name, saved] of Object.entries(others)) {
    try {
      await postUsage(config, name, saved)
    } catch (err) {
      log(`${name}: restore after reset failed: ${err?.message ?? err}`)
    }
  }
  const now = nowSec()
  const state = readState()
  state[agent] = {
    ...state[agent],
    lastSent: { at: now, fingerprint: fingerprint(windows), windows },
    lastAttemptAt: now,
    lastError: null,
    waiterUntil: null,
  }
  delete state[agent].pending
  writeState(state)
  log(`${agent}: force-sent ${fingerprint(windows)}`)
}
