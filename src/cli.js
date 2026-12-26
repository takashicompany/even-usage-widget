import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installStatusLine, readClaudeUsage, STATUSLINE_TAG, statusline, uninstallStatusLine } from './claude.js'
import { syncCodex } from './codex.js'
import { claudeDir, claudeSettingsFile, configDir, DEFAULT_SERVER } from './paths.js'
import { installScheduler, schedulerSupported, uninstallScheduler } from './scheduler.js'
import { readConfig, readState, writeConfig } from './store.js'
import { flush, forceSend } from './sync.js'

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const CLI_PATH = fs.realpathSync(fileURLToPath(import.meta.url))
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const HELP = `even-usage-widget ${VERSION}
Sends Claude Code and Codex usage (%) and reset times to the AI Usage Meter on Even Realities G2.

Usage:
  even-usage-widget setup --key <key>   Connect this PC (key is shown in the Even Hub plugin)
      --no-claude      Do not touch Claude Code
      --no-codex       Do not set up Codex
      --no-schedule    Do not install the background job for Codex
      --force          Force-send current values, overwriting stale higher values on the server
  even-usage-widget status              Show the current state and what the widget shows
  even-usage-widget codex [--force]     Read Codex usage now and send it (--force overwrites stale values)
  even-usage-widget refresh             Read current Claude usage and force-send it (fixes stale values; --force is implied)
  even-usage-widget uninstall           Undo setup (restores your previous status line)
  even-usage-widget --version
  even-usage-widget --help
`

function parseArgs(argv) {
  const flags = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [name, inline] = a.slice(2).split('=', 2)
      if (inline !== undefined) flags[name] = inline
      else if (name === 'key' || name === 'server') flags[name] = argv[++i]
      else flags[name] = true
    } else rest.push(a)
  }
  return { flags, rest }
}

/** Finds an executable on PATH (no shell). */
function which(name) {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const p = path.join(dir, name + ext)
      try {
        fs.accessSync(p, fs.constants.X_OK)
        if (fs.statSync(p).isFile()) return p
      } catch {
        /* not here */
      }
    }
  }
  return null
}

const q = (s) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s)

function ago(at) {
  if (!at) return 'never'
  const m = Math.floor((Date.now() / 1000 - at) / 60)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

function describeWindows(windows) {
  return windows
    .map((w) => {
      const label = w.minutes % 1440 === 0 ? `${w.minutes / 1440}d` : w.minutes % 60 === 0 ? `${w.minutes / 60}h` : `${w.minutes}m`
      const reset = w.resets_at ? new Date(w.resets_at * 1000).toLocaleString() : 'unknown'
      return `${label} ${Math.round(w.used_percent)}% (resets ${reset})`
    })
    .join(', ')
}

function sendResult(decision) {
  if (decision?.force) return 'force-sent'
  if (decision?.action === 'send') {
    const err = readState().codex?.lastError
    return err ? `send failed: ${err}` : 'sent'
  }
  if (decision?.action === 'wait') return 'will be sent shortly'
  return 'unchanged since the last send, nothing to send'
}

async function setup(flags) {
  const key = String(flags.key ?? '').trim().toLowerCase()
  if (!KEY_RE.test(key)) {
    console.error('Error: --key must be the key shown in the AI Usage Meter plugin (a UUID).')
    process.exitCode = 2
    return
  }
  const config = readConfig() ?? {}
  config.key = key
  config.server = (flags.server || config.server || DEFAULT_SERVER).replace(/\/+$/, '')
  writeConfig(config)
  console.log(`Saved key to ${configDir()}`)

  // Claude Code
  if (flags['no-claude']) {
    console.log('Claude Code: skipped (--no-claude)')
  } else if (!fs.existsSync(claudeDir()) && !which('claude')) {
    console.log('Claude Code: not found, skipped')
  } else {
    const command = `${q(process.execPath)} ${q(CLI_PATH)} statusline ${STATUSLINE_TAG}`
    const { file, previous } = installStatusLine(command, config.claude?.previousStatusLine)
    config.claude = { command, previousStatusLine: previous }
    writeConfig(config)
    console.log(`Claude Code: status line registered in ${file}`)
    if (previous) console.log(`  Your existing status line is kept: ${previous.command}`)
    console.log('  Usage is sent after Claude Code receives a response in an interactive session (claude.ai Pro/Max/Ultra plans).')
    if (flags.force) {
      try {
        const windows = await readClaudeUsage()
        if (windows.length) {
          await forceSend('claude', windows)
          console.log(`Claude: ${describeWindows(windows)} (force-sent)`)
        }
      } catch (err) {
        console.log(`Claude: could not force-send current usage: ${err.message}`)
      }
    }
  }

  // Codex
  const codexPath = flags['no-codex'] ? null : which('codex')
  if (flags['no-codex']) {
    console.log('Codex: skipped (--no-codex)')
  } else if (!codexPath) {
    console.log('Codex: `codex` not found on PATH, skipped')
  } else {
    config.codex = { command: codexPath }
    writeConfig(config)
    try {
      const { windows, decision } = await syncCodex(config, { quiet: true, force: !!flags.force })
      console.log(windows.length ? `Codex: ${describeWindows(windows)} (${sendResult(decision)})` : 'Codex: no usage windows returned (is Codex signed in with ChatGPT?)')
    } catch (err) {
      console.log(`Codex: could not read usage: ${err.message}`)
    }
    if (flags['no-schedule']) {
      console.log('Codex: background job skipped (--no-schedule). Run `even-usage-widget codex` to send usage.')
    } else if (!schedulerSupported()) {
      console.log('Codex: background job is not supported on this OS yet. Run `even-usage-widget codex` to send usage.')
    } else {
      try {
        const pathEnv = [...new Set([path.dirname(process.execPath), path.dirname(codexPath), '/usr/local/bin', '/usr/bin', '/bin'])].join(':')
        const what = installScheduler({ node: process.execPath, cli: CLI_PATH, pathEnv })
        config.codex.scheduled = true
        writeConfig(config)
        console.log(`Codex: sends every 5 minutes via ${what}`)
      } catch (err) {
        console.log(`Codex: could not install the background job: ${err.message}`)
      }
    }
  }
  console.log('\nDone. Run `even-usage-widget status` to check.')
}

async function status() {
  const config = readConfig()
  if (!config?.key) {
    console.log('Not set up. Run: even-usage-widget setup --key <key>')
    return
  }
  const state = readState()
  console.log(`Key:     ${config.key}`)
  console.log(`Server:  ${config.server}`)
  console.log(`Config:  ${configDir()}`)
  console.log(`Claude Code: ${config.claude ? `status line in ${claudeSettingsFile()}` : 'not set up'}`)
  console.log(`  last sent: ${ago(state.claude?.lastSent?.at)}${state.claude?.lastError ? `, last error: ${state.claude.lastError}` : ''}`)
  console.log(`Codex: ${config.codex ? (config.codex.scheduled ? 'background job every 5 minutes' : 'manual (`even-usage-widget codex`)') : 'not set up'}`)
  console.log(`  last sent: ${ago(state.codex?.lastSent?.at)}${state.codex?.lastError ? `, last error: ${state.codex.lastError}` : ''}`)
  try {
    const res = await fetch(`${config.server}/v1/widget?key=${config.key}`, { signal: AbortSignal.timeout(10_000) })
    const data = await res.json()
    console.log(`\nThe widget shows:\n${data.text}`)
  } catch (err) {
    console.log(`\nCould not reach the server: ${err.message}`)
  }
}

async function codex(flags) {
  const config = readConfig()
  if (!config?.key) {
    if (!flags.quiet) console.error('Not set up. Run: even-usage-widget setup --key <key>')
    process.exitCode = 2
    return
  }
  try {
    const { windows, decision } = await syncCodex(config, { quiet: !!flags.quiet, force: !!flags.force })
    if (!flags.quiet && windows.length) {
      console.log(`Codex: ${describeWindows(windows)} (${sendResult(decision)})`)
    }
  } catch (err) {
    if (!flags.quiet) console.error(`Codex: ${err.message}`)
    process.exitCode = 1
  }
}

async function refresh() {
  const config = readConfig()
  if (!config?.key) {
    console.error('Not set up. Run: even-usage-widget setup --key <key>')
    process.exitCode = 2
    return
  }
  try {
    const windows = await readClaudeUsage()
    if (windows.length === 0) {
      console.error('Claude: no usage windows returned (is this a Pro/Max/Ultra plan?)')
      process.exitCode = 1
      return
    }
    await forceSend('claude', windows)
    console.log(`Claude: ${describeWindows(windows)} (force-sent)`)
  } catch (err) {
    console.error(`Claude: ${err.message}`)
    process.exitCode = 1
  }
}

function uninstall() {
  const config = readConfig()
  const restored = uninstallStatusLine(config?.claude?.previousStatusLine ?? null)
  if (restored.changed) console.log(`Claude Code: status line restored in ${restored.file} (backup removed)`)
  if (uninstallScheduler()) console.log('Codex: background job removed')
  fs.rmSync(configDir(), { recursive: true, force: true })
  console.log(`Removed ${configDir()}`)
}

export async function main(argv) {
  // Exit quietly when the reader goes away (e.g. `even-usage-widget status | head`).
  process.stdout.on('error', (err) => {
    if (err.code === 'EPIPE') process.exit(0)
    throw err
  })
  const [command, ...args] = argv
  const { flags, rest } = parseArgs(args)
  switch (command) {
    case 'setup':
      return setup(flags)
    case 'statusline':
      return statusline({ force: !!flags.force })
    case 'codex':
      return codex(flags)
    case 'refresh':
      return refresh()
    case 'flush':
      return flush(rest[0], Number(rest[1] ?? 0))
    case 'status':
      return status()
    case 'uninstall':
      return uninstall()
    case '--version':
    case '-v':
      console.log(VERSION)
      return
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP)
      return
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`)
      process.exitCode = 2
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === CLI_PATH) {
  await main(process.argv.slice(2))
}
