import os from 'node:os'
import path from 'node:path'

export const DEFAULT_SERVER = 'https://even-usage-widget.tksc.workers.dev'

export function configDir() {
  if (process.env.EVEN_USAGE_WIDGET_CONFIG_DIR) return process.env.EVEN_USAGE_WIDGET_CONFIG_DIR
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'even-usage-widget')
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'even-usage-widget')
}

export const configFile = () => path.join(configDir(), 'config.json')
export const stateFile = () => path.join(configDir(), 'state.json')
export const logFile = () => path.join(configDir(), 'log.txt')

/** Claude Code's settings directory (honors CLAUDE_CONFIG_DIR). */
export function claudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

export const claudeSettingsFile = () => path.join(claudeDir(), 'settings.json')
