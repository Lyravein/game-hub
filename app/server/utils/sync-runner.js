import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

let envLoaded = false

export function ensureEnvLoaded() {
  if (envLoaded) return
  envLoaded = true
  const envFile = join(process.cwd(), '.env')
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile(envFile) } catch {}
  }
}

const state = {
  inFlight: false,
  child: null,
  lastTriggerAt: null,
  lastFinishedAt: null,
  lastExitCode: null,
  lastError: null,
  lastGame: null,
  lastTriggerSource: null
}

export function getSyncRunnerState() {
  return {
    inFlight: state.inFlight,
    lastTriggerAt: state.lastTriggerAt,
    lastFinishedAt: state.lastFinishedAt,
    lastExitCode: state.lastExitCode,
    lastError: state.lastError,
    lastGame: state.lastGame,
    lastTriggerSource: state.lastTriggerSource
  }
}

export function triggerBackgroundSync({ gameId = null, source = 'manual' } = {}) {
  ensureEnvLoaded()
  if (state.inFlight) {
    return { started: false, reason: 'already_running', state: getSyncRunnerState() }
  }

  const scriptPath = join(process.cwd(), 'scripts', 'sync.js')
  if (!existsSync(scriptPath)) {
    return { started: false, reason: 'script_missing', state: getSyncRunnerState() }
  }

  const args = gameId ? [scriptPath, gameId] : [scriptPath]
  state.inFlight = true
  state.lastTriggerAt = new Date().toISOString()
  state.lastGame = gameId || 'all'
  state.lastTriggerSource = source
  state.lastError = null

  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  })
  state.child = child

  const forward = (stream, logFn) => {
    let buf = ''
    stream?.on('data', chunk => {
      buf += chunk.toString('utf8')
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const line of lines) {
        if (line.trim()) logFn(`[sync-runner] ${line}`)
      }
    })
    stream?.on('end', () => {
      if (buf.trim()) logFn(`[sync-runner] ${buf}`)
    })
  }
  forward(child.stdout, console.log)
  forward(child.stderr, console.error)

  child.on('exit', code => {
    state.inFlight = false
    state.child = null
    state.lastFinishedAt = new Date().toISOString()
    state.lastExitCode = code
    if (code !== 0) state.lastError = `exit_${code}`
  })

  child.on('error', err => {
    state.inFlight = false
    state.child = null
    state.lastFinishedAt = new Date().toISOString()
    state.lastExitCode = -1
    state.lastError = err?.message || 'spawn_error'
    console.error('[sync-runner] failed to start sync:', state.lastError)
  })

  return { started: true, state: getSyncRunnerState() }
}

export function stopBackgroundSync() {
  if (state.child && !state.child.killed) {
    try { state.child.kill('SIGTERM') } catch {}
  }
}
