import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobRegistryLike, JobViewLike } from '../src/background.ts'
import { IdleReaper, idleStopNotice, type IdleShellControl } from '../src/idle.ts'

class FakeShells implements IdleShellControl {
  readonly ownersList: object[] = []
  readonly busyOwners = new Set<object>()
  readonly disposed: { owner: object, reason: string }[] = []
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
})

