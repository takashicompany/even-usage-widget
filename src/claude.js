// Claude Code: status line integration.
// https://code.claude.com/docs/en/statusline
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { claudeDir, claudeSettingsFile } from './paths.js'
import { log, readConfig, writeJson } from './store.js'
import { record } from './sync.js'

/** Known rate-limit windows in the status line JSON and their lengths in minutes. */
const WINDOWS = { five_hour: 300, seven_day: 10080 }

/** Appended to our status line command so it can be recognized later. */
export const STATUSLINE_TAG = '--from=even-usage-widget'

/** Converts the status line JSON's rate_limits into windows; [] when absent. */
export function windowsFromStatusline(input) {
  const limits = input?.rate_limits
  if (!limits || typeof limits !== 'object') return []
  const windows = []
  for (const [name, minutes] of Object.entries(WINDOWS)) {
    const w = limits[name]
    if (!w || typeof w.used_percentage !== 'number') continue
    windows.push({
      minutes,
      used_percent: w.used_percentage,
      resets_at: Number.isInteger(w.resets_at) ? w.resets_at : null,
    })
  }
  return windows
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('')
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c) => (data += c))
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', () => resolve(data))
  })
}

/** Runs the user's previous status line command with the same input and passes its output through. */
function runPrevious(command, input) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] })
    child.on('error', () => resolve(1))
    child.on('close', (code) => resolve(code ?? 0))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** Entry point of `statusline`. Must never fail in a way that breaks Claude Code's status line. */
export async function statusline({ force = false } = {}) {
  const raw = await readStdin()
  const config = readConfig()
  let exitCode = 0
  const previous = config?.claude?.previousStatusLine
  if (previous?.command) exitCode = await runPrevious(previous.command, raw)

  try {
    if (config?.key) {
      const windows = windowsFromStatusline(JSON.parse(raw))
      if (windows.length > 0) await record('claude', windows, { background: true, force })
    }
  } catch (err) {
    log(`claude: statusline error: ${err?.message ?? err}`)
  }
  process.exitCode = exitCode
}

function readSettings(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    throw new Error(`Could not parse ${file}: ${err.message}`)
  }
}

export function isOurStatusLine(statusLine) {
  return typeof statusLine?.command === 'string' && statusLine.command.includes(STATUSLINE_TAG)
}

/**
 * Registers the collector as Claude Code's status line command.
 * Returns the previous statusLine (to keep running it), or null.
 */
export function installStatusLine(command, existingPrevious) {
  const file = claudeSettingsFile()
  const settings = readSettings(file)
  const current = settings.statusLine
  let previous = existingPrevious ?? null
  if (current && !isOurStatusLine(current)) previous = current

  // Back up the settings as they were before the first setup only; re-running
  // setup must not overwrite that backup with our own command.
  const backup = `${file}.even-usage-widget.bak`
  if (fs.existsSync(file) && !fs.existsSync(backup) && !isOurStatusLine(current)) fs.copyFileSync(file, backup)
  // Keep the user's other status line options (padding, refreshInterval, ...).
  const base = previous && previous.type === 'command' ? { ...previous } : {}
  settings.statusLine = { ...base, type: 'command', command }
  writeJson(file, settings)
  return { file, previous }
}

/** Restores the previous status line (or removes ours). */
export function uninstallStatusLine(previous) {
  const file = claudeSettingsFile()
  if (!fs.existsSync(file)) return { file, changed: false }
  const settings = readSettings(file)
  if (!isOurStatusLine(settings.statusLine)) return { file, changed: false }
  if (previous) settings.statusLine = previous
  else delete settings.statusLine
  writeJson(file, settings)
  fs.rmSync(`${file}.even-usage-widget.bak`, { force: true })
  return { file, changed: true }
}

/**
 * Current usage from Anthropic's OAuth usage endpoint. This is the same
 * undocumented endpoint Claude Code's /usage screen uses; it is not a
 * public API and may change or stop working. The access token is read from
 * Claude Code's own credentials file and sent only to api.anthropic.com.
 */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'

/** Converts the usage endpoint response into windows; [] when absent. */
export function windowsFromUsage(data) {
  const windows = []
  for (const [name, minutes] of Object.entries(WINDOWS)) {
    const w = data?.[name]
    if (!w || typeof w.utilization !== 'number') continue
    const resets = w.resets_at ? Math.floor(Date.parse(w.resets_at) / 1000) : null
    windows.push({
      minutes,
      used_percent: typeof w.utilization_precise === 'number' ? w.utilization_precise : w.utilization,
      resets_at: Number.isInteger(resets) ? resets : null,
    })
  }
  return windows
}

/** Reads the current Claude usage windows directly, bypassing status line snapshots. */
export async function readClaudeUsage() {
  const file = `${claudeDir()}/.credentials.json`
  let token
  try {
    token = JSON.parse(fs.readFileSync(file, 'utf8'))?.claudeAiOauth?.accessToken
  } catch {
    throw new Error('Claude Code credentials not found (is Claude Code signed in?)')
  }
  if (!token) throw new Error('Claude Code credentials not found (is Claude Code signed in?)')
  const res = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`usage endpoint returned HTTP ${res.status} (token may have expired; run Claude Code once)`)
  return windowsFromUsage(await res.json())
}
