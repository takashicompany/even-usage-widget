import fs from 'node:fs'
import path from 'node:path'
import { configDir, configFile, logFile, stateFile } from './paths.js'

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Atomic write (write to a temp file, then rename). */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`)
  fs.renameSync(tmp, file)
}

export const readConfig = () => readJson(configFile(), null)
export const writeConfig = (config) => writeJson(configFile(), config)
export const readState = () => readJson(stateFile(), {})
export const writeState = (state) => writeJson(stateFile(), state)

export function log(message) {
  try {
    fs.mkdirSync(configDir(), { recursive: true })
    const file = logFile()
    // Keep the log small.
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.renameSync(file, `${file}.1`)
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`)
  } catch {
    /* logging must never break the status line */
  }
}
