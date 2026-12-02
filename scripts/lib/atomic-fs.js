import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'

// Atomically writes UTF-8 text via sibling temp file + rename so concurrent readers
// (like Nitro /api/feed) never observe truncated or half-written JSON.
export function writeTextAtomic(filePath, text) {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmpPath, text, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {}
    throw err
  }
}

export function writeJsonAtomic(filePath, value) {
  writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

function isLockStale(lockPath, staleMs) {
  try {
    const raw = readFileSync(lockPath, 'utf8')
    const meta = JSON.parse(raw)
    const age = Date.now() - Number(meta.startedAt || 0)
    if (age > staleMs) return true
    if (meta.pid && !isProcessAlive(Number(meta.pid))) return true
    return false
  } catch {
    try {
      const st = statSync(lockPath)
      return Date.now() - st.mtimeMs > staleMs
    } catch {
      return false
    }
  }
}

// Cross-process file lock preventing concurrent sync runs (systemd timer, Nitro auto-sync,
// manual CLI, or POST /api/sync) from colliding on feed files or Vision API quota.
export function acquireFileLock(lockPath, { staleMs = 15 * 60 * 1000 } = {}) {
  const dir = dirname(lockPath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx')
      try {
        const payload = JSON.stringify({ pid: process.pid, startedAt: Date.now() })
        writeFileSync(fd, `${payload}\n`, 'utf8')
      } finally {
        closeSync(fd)
      }
      let released = false
      return {
        acquired: true,
        release() {
          if (released) return
          released = true
          try { unlinkSync(lockPath) } catch {}
        }
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      if (attempt === 0 && isLockStale(lockPath, staleMs)) {
        try { unlinkSync(lockPath) } catch {}
        continue
      }
      let holder = null
      try { holder = JSON.parse(readFileSync(lockPath, 'utf8')) } catch {}
      return { acquired: false, holder, release() {} }
    }
  }
  return { acquired: false, holder: null, release() {} }
}
