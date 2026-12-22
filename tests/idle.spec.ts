import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobRegistryLike, JobViewLike } from '../src/background.ts'
import { IDLE_TIMEOUT_MAX_MS } from '../src/config.ts'
import { IdleReaper, idleStopNotice, type IdleShellControl } from '../src/idle.ts'

class FakeShells implements IdleShellControl {
  readonly ownersList: object[] = []
  readonly busyOwners = new Set<object>()
  readonly disposed: { owner: object, reason: string }[] = []
  readonly disposeFailures = new Map<object, Error>()
  probe: (owner: object) => boolean | undefined | Promise<boolean | undefined> = () => false

  add(owner: object): void {
    this.ownersList.push(owner)
  }

  has(owner: object): boolean {
    return this.ownersList.includes(owner)
  }

  owners(): readonly object[] {
    return this.ownersList
  }

  isBusy(owner: object): boolean {
    return this.busyOwners.has(owner)
  }

  async hasRunningCommands(owner: object): Promise<boolean | undefined> {
    return await this.probe(owner)
  }

  async dispose(owner: object, reason: string): Promise<void> {
    const failure = this.disposeFailures.get(owner)
    if (failure !== undefined) throw failure
    this.disposed.push({ owner, reason })
    const index = this.ownersList.indexOf(owner)
    if (index >= 0) this.ownersList.splice(index, 1)
  }
}

interface FakeAgent {
  readonly id: string
  status: 'idle' | 'running'
}

function agent(id = 'session-1', status: 'idle' | 'running' = 'idle'): FakeAgent {
  return { id, status }
}

function jobRegistry(jobs: () => readonly JobViewLike[]): JobRegistryLike {
  return {
    start: () => { throw new Error('the idle reaper never starts jobs') },
    list: () => jobs(),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('idle persistent shell collection', () => {
  it('operator leaving a shell idle past the timeout gets that shell disposed with a state-loss notice', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 1000
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
    expect(shells.disposed[0]?.reason).toContain('1000 ms idle')
    expect(reaper.takeNotice(owner)).toBe(idleStopNotice(1000))
    expect(reaper.takeNotice(owner)).toBeUndefined()
  })

  it('operator with a fresh message or tool activity gets the idle countdown restarted', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 600
    reaper.touch(owner)
    now = 1599
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 1600
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose agent is running keeps the shell, and the countdown starts after it becomes idle', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent('session-1', 'running')
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 1500
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    owner.status = 'idle'
    now = 2500
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3499
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3500
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator with a foreground call queued or running never has the shell closed underneath it', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    shells.busyOwners.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 2000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    shells.busyOwners.delete(owner)
    now = 2999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3998
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3999
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose session owns a running background job keeps the shell until that job settles', async () => {
    let now = 0
    let jobs: JobViewLike[] = [{ kind: 'msys-bash', owner: 'session-1', status: 'running' }]
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, jobs: () => jobRegistry(() => jobs), now: () => now })
    reaper.touch(owner)
    now = 1500
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    jobs = [{ kind: 'msys-bash', owner: 'session-1', status: 'completed' }]
    now = 2499
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3498
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 3499
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose session owns a stopping background job keeps the shell until that job settles', async () => {
    // Given a shell whose session owns a job that is already being stopped,
    let now = 0
    let jobs: JobViewLike[] = [{ kind: 'msys-bash', owner: 'session-1', status: 'stopping' }]
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, jobs: () => jobRegistry(() => jobs), now: () => now })
    reaper.touch(owner)
    // When a sweep runs past the idle timeout while the job is still stopping,
    now = 1000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    // And once that job reports completed, the reaper closes it only after a full idle window.
    jobs = [{ kind: 'msys-bash', owner: 'session-1', status: 'completed' }]
    now = 1999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2998
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2999
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose background job runs across the maximum idle threshold keeps the shell until it settles', async () => {
    // Given the maximum configurable idle timeout and a running background job,
    let now = 0
    let jobs: JobViewLike[] = [{ kind: 'msys-bash', owner: 'session-1', status: 'running' }]
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({
      idleTimeoutMs: IDLE_TIMEOUT_MAX_MS,
      shells,
      jobs: () => jobRegistry(() => jobs),
      now: () => now,
    })
    reaper.touch(owner)
    // When the clock reaches that maximum while the job is still running,
    now = IDLE_TIMEOUT_MAX_MS
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    // And once the job settles, a full maximum window still has to pass before disposal.
    jobs = [{ kind: 'msys-bash', owner: 'session-1', status: 'completed' }]
    now += 1
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now += IDLE_TIMEOUT_MAX_MS - 1
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now += 1
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator seeing another session job or an unowned job still gets an idle shell closed', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const jobs: JobViewLike[] = [
      { owner: 'session-2', status: 'running' },
      { status: 'running' },
    ]
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, jobs: () => jobRegistry(() => jobs), now: () => now })
    reaper.touch(owner)
    now = 1000
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose shell has an in-shell background child keeps the shell until jobs -rp reports none', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    shells.probe = () => true
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 1000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    shells.probe = () => false
    now = 1999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2998
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2999
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose shell probe cannot answer keeps the shell rather than guessing', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    shells.probe = () => undefined
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 5000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
  })

  it('operator queuing a new foreground call during the probe keeps the shell because the recheck sees it', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    shells.probe = () => {
      shells.busyOwners.add(owner)
      return false
    }
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 1000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
  })

  it('operator disposing an agent clears both its idle tracking and any undelivered notice', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 1000
    await reaper.sweep()
    reaper.forget(owner)
    expect(reaper.takeNotice(owner)).toBeUndefined()
    shells.add(owner)
    reaper.touch(owner)
    now = 1500
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator disabling idle collection with zero timeout sees neither sweeps nor timer disposal', async () => {
    vi.useFakeTimers()
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 0, checkIntervalMs: 10, shells, now: () => now })
    reaper.touch(owner)
    reaper.start()
    now = 10_000
    await reaper.sweep()
    await vi.advanceTimersByTimeAsync(100)
    expect(shells.disposed).toEqual([])
    reaper.stop()
  })

  it('operator relying on the periodic timer gets one sweep per interval and none after stop', async () => {
    vi.useFakeTimers()
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, checkIntervalMs: 250, shells, now: () => Date.now() })
    reaper.touch(owner)
    reaper.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(shells.disposed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(shells.disposed).toHaveLength(1)
    reaper.stop()
  })

  it('operator whose job registry throws keeps the shell because background work cannot be ruled out', async () => {
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const warnings: string[] = []
    const jobs = (): JobRegistryLike => ({
      start: () => { throw new Error('unused') },
      list: () => { throw new Error('registry unavailable') },
    })
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, jobs, now: () => now, warn: message => { warnings.push(message) } })
    reaper.touch(owner)
    now = 5000
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    expect(warnings.join('\n')).toContain('registry unavailable')
  })
  it('operator whose shell command probe throws keeps the shell and records one warning', async () => {
    // Given a shell whose job-table probe rejects,
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    const warnings: string[] = []
    shells.probe = () => { throw new Error('probe channel closed') }
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now, warn: message => { warnings.push(message) } })
    reaper.touch(owner)
    // When the sweep probes it past the idle timeout,
    now = 1000
    await reaper.sweep()
    // Then the shell stayed because an unknown probe cannot prove it is idle.
    expect(shells.disposed).toEqual([])
    expect(warnings.join('\n')).toContain('probe channel closed')
    // And once the probe answers false, the countdown restarts and later closes it.
    shells.probe = () => false
    now = 1999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2998
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2999
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator whose shell disposal throws gets a warning, no false stop notice, and a later sweep retries', async () => {
    // Given a shell whose disposal fails once,
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    shells.disposeFailures.set(owner, new Error('shell process refused to die'))
    const warnings: string[] = []
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now, warn: message => { warnings.push(message) } })
    reaper.touch(owner)
    // When the sweep attempts disposal,
    now = 1000
    await reaper.sweep()
    // Then it warns without telling the next call the shell was stopped.
    expect(shells.disposed).toEqual([])
    expect(warnings.join('\n')).toContain('shell process refused to die')
    expect(reaper.takeNotice(owner)).toBeUndefined()
    // And after the failure clears, a full idle timeout passes before a retry closes it.
    shells.disposeFailures.clear()
    now = 1999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 2999
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
    expect(reaper.takeNotice(owner)).toBe(idleStopNotice(1000))
  })

  it('operator whose sweep overlaps another sweep in flight gets one probe and one disposal', async () => {
    // Given a shell probe that stays pending while a second sweep is requested,
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    shells.add(owner)
    let probes = 0
    let release: ((value: boolean | undefined) => void) | undefined
    shells.probe = () => {
      probes += 1
      return new Promise<boolean | undefined>(resolve => { release = resolve })
    }
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    now = 1000
    // When two sweeps run while the first probe has not answered,
    const first = reaper.sweep()
    const second = reaper.sweep()
    release?.(false)
    await Promise.all([first, second])
    // Then only the first sweep probed and disposed the shell.
    expect(probes).toBe(1)
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator with two idle shells keeps the one whose disposal failed while the other closes', async () => {
    // Given two idle shells, one whose disposal rejects,
    let now = 0
    const shells = new FakeShells()
    const failing = agent('session-failing')
    const healthy = agent('session-healthy')
    shells.add(failing)
    shells.add(healthy)
    shells.disposeFailures.set(failing, new Error('disposal failed for one shell'))
    const warnings: string[] = []
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now, warn: message => { warnings.push(message) } })
    reaper.touch(failing)
    reaper.touch(healthy)
    // When one sweep closes both,
    now = 1000
    await reaper.sweep()
    // Then the healthy shell is closed with its notice while the failing one survives.
    expect(shells.disposed.map(entry => entry.owner)).toEqual([healthy])
    expect(reaper.takeNotice(healthy)).toBe(idleStopNotice(1000))
    expect(reaper.takeNotice(failing)).toBeUndefined()
    expect(warnings.join('\n')).toContain('disposal failed for one shell')
  })

  it('operator touching an owner with no live shell never shortens the next shell\'s idle window', async () => {
    // Given an owner touched before it has a live shell,
    let now = 0
    const shells = new FakeShells()
    const owner = agent()
    const reaper = new IdleReaper({ idleTimeoutMs: 1000, shells, now: () => now })
    reaper.touch(owner)
    // When that owner gets a shell much later,
    now = 5000
    shells.add(owner)
    await reaper.sweep()
    // Then its idle window starts at first observation, not at the earlier touch.
    expect(shells.disposed).toEqual([])
    now = 5999
    await reaper.sweep()
    expect(shells.disposed).toEqual([])
    now = 6000
    await reaper.sweep()
    expect(shells.disposed).toHaveLength(1)
  })

  it('operator with a short timeout gets the one-second sweep floor, and start stays idempotent', async () => {
    // Given a timeout whose quarter is below the one-second floor,
    vi.useFakeTimers()
    const shells = new FakeShells()
    const reaper = new IdleReaper({ idleTimeoutMs: 400, shells, now: () => Date.now() })
    const sweep = vi.spyOn(reaper, 'sweep').mockResolvedValue(undefined)
    // When the reaper starts twice,
    reaper.start()
    reaper.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(sweep).not.toHaveBeenCalled()
    // Then one interval later it has swept exactly once.
    await vi.advanceTimersByTimeAsync(1)
    expect(sweep).toHaveBeenCalledTimes(1)
    reaper.stop()
  })

  it('operator with the maximum timeout gets a sweep every thirty seconds at most', async () => {
    // Given the maximum one-hour timeout, whose quarter exceeds the thirty-second cap,
    vi.useFakeTimers()
    const shells = new FakeShells()
    const reaper = new IdleReaper({ idleTimeoutMs: IDLE_TIMEOUT_MAX_MS, shells, now: () => Date.now() })
    const sweep = vi.spyOn(reaper, 'sweep').mockResolvedValue(undefined)
    // When the reaper starts,
    reaper.start()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(sweep).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    // Then the cap decides the sweep interval.
    expect(sweep).toHaveBeenCalledTimes(1)
    reaper.stop()
  })
})

