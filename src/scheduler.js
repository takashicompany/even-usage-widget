// Runs `even-usage-widget codex` every 5 minutes in the background.
// Linux: systemd user timer. macOS: launchd agent. Windows: not supported yet.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const NAME = 'even-usage-widget-codex'
const LAUNCHD_LABEL = 'company.takashi.even-usage-widget.codex'
const INTERVAL_SECONDS = 300

export function schedulerSupported() {
  return process.platform === 'linux' || process.platform === 'darwin'
}

function systemdDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'systemd', 'user')
}

function launchdFile() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
}

const quote = (s) => `"${s.replace(/(["\\])/g, '\\$1')}"`
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * @param {{node: string, cli: string, pathEnv: string}} opts
 * @returns {string} a description of what was installed
 */
export function installScheduler({ node, cli, pathEnv }) {
  if (process.platform === 'linux') {
    const dir = systemdDir()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, `${NAME}.service`),
      `[Unit]
Description=Send Codex usage to the AI Usage Meter

[Service]
Type=oneshot
Environment=${quote(`PATH=${pathEnv}`)}
ExecStart=${quote(node)} ${quote(cli)} codex --quiet
`,
    )
    fs.writeFileSync(
      path.join(dir, `${NAME}.timer`),
      `[Unit]
Description=Send Codex usage to the AI Usage Meter every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=${INTERVAL_SECONDS}s
Persistent=true

[Install]
WantedBy=timers.target
`,
    )
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
    execFileSync('systemctl', ['--user', 'enable', '--now', `${NAME}.timer`], { stdio: 'ignore' })
    return `systemd user timer ${NAME}.timer (${dir})`
  }
  if (process.platform === 'darwin') {
    const file = launchdFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(cli)}</string>
    <string>codex</string>
    <string>--quiet</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(pathEnv)}</string></dict>
  <key>StartInterval</key><integer>${INTERVAL_SECONDS}</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`,
    )
    const domain = `gui/${process.getuid()}`
    try {
      execFileSync('launchctl', ['bootout', domain, file], { stdio: 'ignore' })
    } catch {
      /* not loaded yet */
    }
    execFileSync('launchctl', ['bootstrap', domain, file], { stdio: 'ignore' })
    return `launchd agent ${LAUNCHD_LABEL} (${file})`
  }
  throw new Error('Automatic Codex sync is not supported on this OS yet.')
}

export function uninstallScheduler() {
  if (process.platform === 'linux') {
    const dir = systemdDir()
    const timer = path.join(dir, `${NAME}.timer`)
    if (!fs.existsSync(timer)) return false
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', `${NAME}.timer`], { stdio: 'ignore' })
    } catch {
      /* already stopped */
    }
    fs.rmSync(timer, { force: true })
    fs.rmSync(path.join(dir, `${NAME}.service`), { force: true })
    try {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
    } catch {
      /* ignore */
    }
    return true
  }
  if (process.platform === 'darwin') {
    const file = launchdFile()
    if (!fs.existsSync(file)) return false
    try {
      execFileSync('launchctl', ['bootout', `gui/${process.getuid()}`, file], { stdio: 'ignore' })
    } catch {
      /* not loaded */
    }
    fs.rmSync(file, { force: true })
    return true
  }
  return false
}
