/**
 * Closes persistent bash shells after their owning agent has been idle with no running work.
 * Touches come from msys_bash calls, agent status/idle transitions, and inbox insertions; the
 * periodic sweep only disposes a shell after the timeout, with no foreground call, no active
 * background job owned by the agent, and no running shell child process.
 */

import type { JobRegistryLike, JobViewLike } from './background.ts'

/** Shell registry surface the idle reaper depends on. */
export interface IdleShellControl {
  has(owner: object): boolean
  owners(): readonly object[]
  isBusy(owner: object): boolean
  hasRunningCommands(owner: object): Promise<boolean | undefined>
  dispose(owner: object, reason: string): Promise<void>
}

/** Tool-facing hook that records activity and hands the idle-stop notice to the next call. */
export interface IdleActivityHook {
  touch(owner: object): void
  takeNotice(owner: object): string | undefined
}

/** Options for {@link IdleReaper}; timers and clocks are injectable for deterministic tests. */
export interface IdleReaperOptions {
  readonly idleTimeoutMs: number
  readonly shells: IdleShellControl
  readonly jobs?: () => JobRegistryLike | undefined
  readonly checkIntervalMs?: number
  readonly now?: () => number
  readonly warn?: (message: string) => void
}

/** Build the model-visible line explaining that an idle shell was stopped and state was lost. */
export function idleStopNotice(idleTimeoutMs: number): string {
  return '[msys_bash: the persistent shell was stopped after ' + idleTimeoutMs.toString()
    + ' ms idle; working directory and environment changes from earlier calls are gone, and the next shell starts fresh in the session working directory]'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ownerString(owner: object, key: 'id' | 'status'): string | undefined {
  const value: unknown = Reflect.get(owner, key)
  return typeof value === 'string' ? value : undefined
}

/** Periodic idle collector for persistent shells. */
export class IdleReaper implements IdleActivityHook {
  private readonly lastActivity = new Map<object, number>()
  private readonly busy = new Set<object>()
  private readonly notices = new WeakMap<object, string>()
  private timer: ReturnType<typeof setInterval> | undefined
  private sweeping = false
  private readonly now: () => number
  private readonly intervalMs: number

  constructor(private readonly options: IdleReaperOptions) {
    this.now = options.now ?? (() => Date.now())
    this.intervalMs = options.checkIntervalMs
      ?? Math.min(30_000, Math.max(1000, Math.floor(options.idleTimeoutMs / 4)))
  }

  /** Start the periodic sweep when idle collection is enabled. */
  start(): void {
    if (this.timer !== undefined || this.options.idleTimeoutMs <= 0) return
    this.timer = setInterval(() => { void this.sweep() }, this.intervalMs)
    this.timer.unref?.()
  }

  /** Stop the periodic sweep; outstanding shells stay untouched. */
  stop(): void {
    if (this.timer === undefined) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  /** Record activity for an owner that currently has a live shell. */
  touch(owner: object): void {
    if (!this.options.shells.has(owner)) return
    this.lastActivity.set(owner, this.now())
  }

  /** Consume the one-shot notice left by an idle stop. */
  takeNotice(owner: object): string | undefined {
    const notice = this.notices.get(owner)
    if (notice !== undefined) this.notices.delete(owner)
    return notice
  }

  /** Forget tracking and any undelivered notice when the owning agent is disposed. */
  forget(owner: object): void {
    this.lastActivity.delete(owner)
    this.busy.delete(owner)
    this.notices.delete(owner)
  }

  /** Check every live shell once and close candidates that stay idle through all checks. */
  async sweep(): Promise<void> {
    if (this.sweeping || this.options.idleTimeoutMs <= 0) return
    this.sweeping = true
    try {
      const now = this.now()
      const candidates: object[] = []
      for (const owner of this.options.shells.owners()) {
        if (this.isBusy(owner)) {
          this.markBusy(owner, now)
          continue
        }
        if (!this.options.shells.has(owner)) {
          this.lastActivity.delete(owner)
          this.busy.delete(owner)
          continue
        }
        if (this.busy.delete(owner)) {
          // Busy work just ended; count the full idle timeout from this observation.
          this.lastActivity.set(owner, now)
          continue
        }
        const last = this.lastActivity.get(owner)
        if (last === undefined) {
          this.lastActivity.set(owner, now)
          continue
        }
        if (now - last < this.options.idleTimeoutMs) continue
        candidates.push(owner)
      }
      await Promise.all(candidates.map(owner => this.closeIfStillIdle(owner, now)))
    } finally {
      this.sweeping = false
    }
  }

  private isBusy(owner: object): boolean {
    if (this.options.shells.isBusy(owner)) return true
    // Only an idle agent can lose its shell; a running turn, new message, or tool work keeps it.
    if (ownerString(owner, 'status') !== 'idle') return true
    return this.hasActiveJobs(owner)
  }

  private hasActiveJobs(owner: object): boolean {
    const registry = this.options.jobs?.()
    if (registry === undefined || typeof registry.list !== 'function') return false
    const agentId = ownerString(owner, 'id')
    if (agentId === undefined) return true
    let listed: readonly JobViewLike[]
    try {
      listed = registry.list(agentId)
    } catch (error) {
      // An unreadable registry cannot prove the absence of background work, so keep the shell.
      this.options.warn?.('dsh-msys-bash: idle shell check could not list background jobs: ' + messageOf(error))
      return true
    }
    if (!Array.isArray(listed)) return true
    return listed.some(job => job.owner === agentId
      && (job.status === 'running' || job.status === 'stopping'))
  }

  private markBusy(owner: object, now: number): void {
    if (!this.options.shells.has(owner)) return
    this.busy.add(owner)
    this.lastActivity.set(owner, now)
  }

  private async closeIfStillIdle(owner: object, now: number): Promise<void> {
    try {
      if (this.isBusy(owner) || !this.options.shells.has(owner)) {
        this.markBusy(owner, now)
        return
      }
      let commandsRunning: boolean | undefined
      try {
        commandsRunning = await this.options.shells.hasRunningCommands(owner)
      } catch (error) {
        this.options.warn?.('dsh-msys-bash: idle shell command probe failed: ' + messageOf(error))
        commandsRunning = undefined
      }
      // An unknown probe result protects the shell: a shell child may own long-running work.
      if (commandsRunning !== false) {
        this.markBusy(owner, now)
        return
      }
      // A foreground call may have been queued or started while the probe ran.
      if (this.isBusy(owner) || !this.options.shells.has(owner)) {
        this.markBusy(owner, now)
        return
      }
      this.lastActivity.delete(owner)
      this.busy.delete(owner)
      await this.options.shells.dispose(owner, 'the shell was stopped after ' + this.options.idleTimeoutMs.toString() + ' ms idle')
      this.notices.set(owner, idleStopNotice(this.options.idleTimeoutMs))
    } catch (error) {
      this.options.warn?.('dsh-msys-bash: idle shell disposal failed: ' + messageOf(error))
    }
  }
}

