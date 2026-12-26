import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'euw-test-'))
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude')
process.env.EVEN_USAGE_WIDGET_CONFIG_DIR = path.join(tmp, 'config')

const { windowsFromStatusline, windowsFromUsage, installStatusLine, uninstallStatusLine, isOurStatusLine } = await import('../src/claude.js')
const { windowsFromRateLimits } = await import('../src/codex.js')
const { decide, fingerprint, mergeWindows, record, MIN_INTERVAL } = await import('../src/sync.js')

test('windowsFromStatusline maps five_hour and seven_day', () => {
  const w = windowsFromStatusline({
    rate_limits: {
      five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
      seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
      spend_limit: { used_percentage: 62.8, resets_at: 1740787200 },
    },
  })
  assert.deepEqual(w, [
    { minutes: 300, used_percent: 23.5, resets_at: 1738425600 },
    { minutes: 10080, used_percent: 41.2, resets_at: 1738857600 },
  ])
  assert.deepEqual(windowsFromStatusline({}), [])
  assert.deepEqual(windowsFromStatusline({ rate_limits: { five_hour: {} } }), [])
})

test('windowsFromRateLimits maps primary and secondary', () => {
  assert.deepEqual(
    windowsFromRateLimits({ primary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1796894487 }, secondary: null }),
    [{ minutes: 10080, used_percent: 3, resets_at: 1796894487 }],
  )
  assert.deepEqual(windowsFromRateLimits(null), [])
})

test('decide: first send, throttle, heartbeat', () => {
  const w1 = [{ minutes: 300, used_percent: 10.2, resets_at: 100 }]
  const w1b = [{ minutes: 300, used_percent: 10.4, resets_at: 100 }]
  const w2 = [{ minutes: 300, used_percent: 11, resets_at: 100 }]
  assert.equal(fingerprint(w1), fingerprint(w1b))
  assert.deepEqual(decide({}, w1, 1000), { action: 'send' })
  const sent = { lastSent: { at: 1000, fingerprint: fingerprint(w1) } }
  assert.deepEqual(decide(sent, w1b, 1010), { action: 'skip' })
  assert.deepEqual(decide(sent, w2, 1010), { action: 'wait', until: 1000 + MIN_INTERVAL })
  assert.deepEqual(decide(sent, w2, 1000 + MIN_INTERVAL), { action: 'send' })
  assert.deepEqual(decide(sent, w1, 1000 + 86400), { action: 'skip' }) // unchanged: never resent
  const failed = { ...sent, lastAttemptAt: 2000, lastError: 'HTTP 500' }
  assert.equal(decide(failed, w2, 2010).action, 'wait')
})

test('installStatusLine keeps an existing status line and restores it', () => {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const original = { type: 'command', command: '~/.claude/my-statusline.sh', padding: 2 }
  fs.writeFileSync(file, JSON.stringify({ model: 'opus', statusLine: original }))

  const ours = 'node cli.js statusline --from=even-usage-widget'
  const { previous } = installStatusLine(ours, null)
  assert.deepEqual(previous, original)
  let settings = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(settings.model, 'opus')
  assert.deepEqual(settings.statusLine, { type: 'command', command: ours, padding: 2 })
  assert.ok(isOurStatusLine(settings.statusLine))
  assert.ok(fs.existsSync(`${file}.even-usage-widget.bak`))

  // Running setup again must not lose the original status line.
  const again = installStatusLine(ours, previous)
  assert.deepEqual(again.previous, original)
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.even-usage-widget.bak`, 'utf8')).statusLine, original)

  assert.equal(uninstallStatusLine(previous).changed, true)
  settings = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(settings.statusLine, original)
  assert.equal(fs.existsSync(`${file}.even-usage-widget.bak`), false)
})

test('installStatusLine without an existing status line', () => {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json')
  fs.writeFileSync(file, JSON.stringify({}))
  const { previous } = installStatusLine('x statusline --from=even-usage-widget', null)
  assert.equal(previous, null)
  uninstallStatusLine(null)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).statusLine, undefined)
})

test('mergeWindows: an idle session cannot overwrite newer values', () => {
  const now = 1000
  const d7 = (used_percent, resets_at) => ({ minutes: 10080, used_percent, resets_at })
  const h5 = (used_percent, resets_at) => ({ minutes: 300, used_percent, resets_at })
  // Same period: the higher percent wins.
  assert.deepEqual(mergeWindows([d7(95, 5000)], [d7(94, 5000)], now), [d7(95, 5000)])
  assert.deepEqual(mergeWindows([d7(94, 5000)], [d7(95, 5000)], now), [d7(95, 5000)])
  // Small jitter in the reset time is the same period.
  assert.deepEqual(mergeWindows([d7(95, 5000)], [d7(94, 5060)], now), [d7(95, 5000)])
  // A newer period wins even with a lower percent.
  assert.deepEqual(mergeWindows([d7(2, 90000)], [d7(95, 5000)], now), [d7(2, 90000)])
  assert.deepEqual(mergeWindows([d7(95, 5000)], [d7(2, 90000)], now), [d7(2, 90000)])
  // Expired values count as 0% with an unknown reset time.
  const expired = { minutes: 10080, used_percent: 0, resets_at: null }
  assert.deepEqual(mergeWindows([d7(95, 900)], [d7(95, 900)], now), [expired])
  assert.deepEqual(mergeWindows([expired], [d7(95, 900)], now), [expired])
  assert.deepEqual(mergeWindows([expired], [d7(3, 90000)], now), [d7(3, 90000)])
  // Windows are merged separately; a window missing from the input is kept.
  assert.deepEqual(
    fingerprint(mergeWindows([h5(40, 2000), d7(95, 5000)], [d7(94, 5000)], now)),
    fingerprint([h5(40, 2000), d7(95, 5000)]),
  )
  // Nothing known yet: the input is used as is.
  assert.deepEqual(mergeWindows(undefined, [d7(10, 5000)], now), [d7(10, 5000)])
})

test('windowsFromUsage maps the OAuth usage response', () => {
  const w = windowsFromUsage({
    five_hour: null,
    seven_day: { utilization: 48, utilization_precise: 47.4, resets_at: '2026-12-27T12:00:00+00:00' },
  })
  assert.deepEqual(w, [{ minutes: 10080, used_percent: 47.4, resets_at: 1798372800 }])
  assert.deepEqual(windowsFromUsage({}), [])
  assert.deepEqual(windowsFromUsage(null), [])
})


test('record with force overwrites stale higher values and preserves the other agent', async () => {
  const configDir = process.env.EVEN_USAGE_WIDGET_CONFIG_DIR
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ key: 'test-key', server: 'https://example.test' }))
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null
    calls.push({ path: new URL(url).pathname, body })
    const data = new URL(url).pathname === '/v1/history'
      ? { agents: { claude: { windows: [{ minutes: 10080, used_percent: 84, resets_at: 9999999999 }] }, codex: { windows: [{ minutes: 10080, used_percent: 1, resets_at: 9999999999 }] } } }
      : { ok: true }
    return { ok: true, json: async () => data }
  }
  try {
    const current = [{ minutes: 10080, used_percent: 47, resets_at: 9999999999 }]
    assert.deepEqual(await record('claude', current, { background: false, force: true }), { action: 'send', force: true })
    assert.deepEqual(calls.map((c) => c.path), ['/v1/history', '/v1/reset', '/v1/usage', '/v1/usage'])
    assert.equal(calls[2].body.agent, 'claude')
    assert.equal(calls[2].body.windows[0].used_percent, 47)
    assert.equal(calls[3].body.agent, 'codex')
    assert.equal(calls[3].body.windows[0].used_percent, 1)
    // Identical forced values moments later are skipped (no repeated reset).
    assert.deepEqual(await record('claude', current, { background: false, force: true }), { action: 'skip' })
    assert.equal(calls.length, 4)
  } finally {
    globalThis.fetch = originalFetch
  }
})
