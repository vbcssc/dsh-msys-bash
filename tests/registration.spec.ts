import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { IdleReaper, idleStopNotice } from '../src/idle.ts'
import { registerMsysBash } from '../src/index.ts'
import { resolveConfig } from '../src/config.ts'
import { ShellRegistry } from '../src/shell.ts'
import { bashPath, binDir, runtimeRoot } from '../src/runtime.ts'
import { createSubprocessRuntime, RUNNABLE } from './shared/subprocess-runtime.ts'

interface ToolLike {
  name: string
  execute(args: { command: string }, exec: unknown): Promise<unknown>
}

interface ShellToolValue {
  stdout: string
  stderr: string
  exitCode: number
  notice?: string
}

interface JobView {
  owner?: string
  status: string
}

interface Wiring {
  readonly ctx: Context
  readonly listeners: Map<string, ((payload: { agent: object }) => void)[]>
  readonly cleanups: (() => unknown)[]
  readonly tools: ToolLike[]
  readonly unregistered: { count: number }
  readonly logs: string[]
  readonly jobs: { items: JobView[] }
  emit(event: string, agent: object): void
  disposeEffects(): Promise<void>
}

const RUNTIME = { bash: bashPath(), bin: binDir(), payloadRoot: runtimeRoot(), source: 'package' as const }

function makeWiring(): Wiring {
  const listeners = new Map<string, ((payload: { agent: object }) => void)[]>()
  const cleanups: (() => unknown)[] = []
  const tools: ToolLike[] = []
  const unregistered = { count: 0 }
  const logs: string[] = []
  const jobs = { items: [] as JobView[] }
  let effectsDisposed = false
  const policy = { mode: 'danger-full-access', workspaceRoot: process.cwd() }
  const ctx = {
    logger: {
      info: (message: string) => { logs.push('info ' + message) },
      warn: (message: string) => { logs.push('warn ' + message) },
      error: (message: string) => { logs.push('error ' + message) },
    },
    get: (service: string) => {
      if (service === 'sandboxPolicy') return { resolve: () => policy }
      if (service === 'jobs') {
        return {
          start: () => { throw new Error('the wiring tests never start jobs') },
          list: (owner?: string) => jobs.items.filter(job => job.owner === owner),
        }
      }
      return undefined
    },
    on: (event: string, handler: (payload: { agent: object }) => void) => {
      const handlers = listeners.get(event) ?? []
      handlers.push(handler)
      listeners.set(event, handlers)
      return () => {
        const index = handlers.indexOf(handler)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    effect: (body: () => unknown) => {
      const cleanup = body()
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => unknown)
      return () => {}
    },
    tools: {
      register: (tool: ToolLike) => {
        tools.push(tool)
        return () => { unregistered.count += 1 }
      },
    },
    subprocess: createSubprocessRuntime(),
  } as unknown as Context
  return {
    ctx, listeners, cleanups, tools, unregistered, logs, jobs,
    emit(event, agent) {
      for (const handler of listeners.get(event) ?? []) handler({ agent })
    },
    async disposeEffects() {
      if (effectsDisposed) return
      effectsDisposed = true
      for (const cleanup of [...cleanups].reverse()) await cleanup()
    },
  }
}

function agent(id = 'session-wire') {
  return { id, status: 'idle', session: { header: { cwd: process.cwd() } } }
}

async function runTool(tool: ToolLike, owner: object, command: string): Promise<ShellToolValue> {
  return await tool.execute({ command }, { agent: owner } as never) as ShellToolValue
}

/** Track only disposals whose promise has settled, because the notice is written after dispose resolves. */
function trackIdleDisposals(): () => boolean {
  let done = 0
  const original = ShellRegistry.prototype.dispose
  vi.spyOn(ShellRegistry.prototype, 'dispose').mockImplementation(function (this: ShellRegistry, owner: object, reason: string) {
    return original.call(this, owner, reason).finally(() => {
      if (reason.includes('ms idle')) done += 1
    })
  })
  return () => done > 0
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition was not reached within ' + timeoutMs.toString() + ' ms')
    await new Promise<void>(resolve => { setTimeout(resolve, 25) })
  }
}

afterEach(() => { vi.restoreAllMocks() })

describe.skipIf(!RUNNABLE)('the msys_bash registration wiring', () => {
  it('operator with idle collection on gets the reaper started and status, inbox, and disposed listeners wired', async () => {
    // Given spies on the reaper and shell registry,
    const start = vi.spyOn(IdleReaper.prototype, 'start')
    const stop = vi.spyOn(IdleReaper.prototype, 'stop')
    const touch = vi.spyOn(IdleReaper.prototype, 'touch')
    const forget = vi.spyOn(IdleReaper.prototype, 'forget')
    const dispose = vi.spyOn(ShellRegistry.prototype, 'dispose')
    const disposeAll = vi.spyOn(ShellRegistry.prototype, 'disposeAll')
    const wiring = makeWiring()
    try {
      // When the plugin registers with idle collection enabled,
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 600_000, replacePwsh: false }), RUNTIME)
      expect(wiring.tools.map(tool => tool.name)).toEqual(['msys_bash'])
      expect(start).toHaveBeenCalledTimes(1)
      const owner = agent()
      // Then status and inbox events touch the same agent's idle timer,
      wiring.emit('agent/status', owner)
      wiring.emit('agent/inbox/inserted', owner)
      expect(touch).toHaveBeenCalledTimes(2)
      expect(touch).toHaveBeenNthCalledWith(1, owner)
      expect(touch).toHaveBeenNthCalledWith(2, owner)
      // And agent disposal forgets the idle tracking and disposes that shell.
      wiring.emit('agent/disposed', owner)
      expect(forget).toHaveBeenCalledWith(owner)
      expect(dispose).toHaveBeenCalledWith(owner, 'the owning agent was disposed')
      // And unloading stops the reaper, unregisters the tool, and disposes every shell.
      await wiring.disposeEffects()
      expect(stop).toHaveBeenCalled()
      expect(disposeAll).toHaveBeenCalledWith('the dsh-msys-bash plugin was unloaded')
      expect(wiring.unregistered.count).toBe(1)
    } finally {
      await wiring.disposeEffects()
    }
  })

  it('operator turning idle collection off gets no reaper start, no idle listeners, and an untouched shell', async () => {
    // Given spies on the reaper and a zero timeout,
    const start = vi.spyOn(IdleReaper.prototype, 'start')
    const touch = vi.spyOn(IdleReaper.prototype, 'touch')
    const wiring = makeWiring()
    const owner = agent()
    try {
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 0, replacePwsh: false }), RUNTIME)
      // When the plugin registers with idle collection disabled,
      expect(start).not.toHaveBeenCalled()
      expect(touch).not.toHaveBeenCalled()
      expect(wiring.listeners.has('agent/status')).toBe(false)
      expect(wiring.listeners.has('agent/inbox/inserted')).toBe(false)
      expect(wiring.listeners.has('agent/disposed')).toBe(true)
      // Then a live shell survives past a sweep window and the next call keeps its state.
      const tool = wiring.tools[0] as ToolLike
      const first = await runTool(tool, owner, 'export KEEP_MARK=kept; echo ready')
      expect(first.exitCode).toBe(0)
      await new Promise<void>(resolve => { setTimeout(resolve, 1200) })
      const second = await runTool(tool, owner, 'echo "keep=${KEEP_MARK:-gone}"')
      expect(second.stdout).toContain('keep=kept')
      expect(second.notice).toBeUndefined()
    } finally {
      await wiring.disposeEffects()
    }
  })

  it('operator leaving a registered tool shell idle gets it closed and the notice on the next call', async () => {
    // Given a plugin registered with a short idle timeout and a real shell,
    const idleDisposed = trackIdleDisposals()
    const wiring = makeWiring()
    const owner = agent()
    try {
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 300, replacePwsh: false }), RUNTIME)
      const tool = wiring.tools[0] as ToolLike
      const first = await runTool(tool, owner, 'export WIRE_MARK=kept; echo first')
      expect(first.stdout.trim()).toBe('first')
      // When the idle timer closes the shell,
      await waitUntil(idleDisposed, 5000)
      // Then the next call gets a fresh shell and the one-shot notice.
      const second = await runTool(tool, owner, 'echo "mark=${WIRE_MARK:-gone}"')
      expect(second.stdout).toContain('mark=gone')
      expect(second.notice).toBe(idleStopNotice(300))
    } finally {
      await wiring.disposeEffects()
    }
  })

  it('operator disposing an agent gets its live shell closed so the next call starts fresh', async () => {
    // Given a plugin with a live shell and the agent-disposed listener,
    const dispose = vi.spyOn(ShellRegistry.prototype, 'dispose')
    const forget = vi.spyOn(IdleReaper.prototype, 'forget')
    const wiring = makeWiring()
    const owner = agent()
    try {
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 600_000, replacePwsh: false }), RUNTIME)
      const tool = wiring.tools[0] as ToolLike
      const first = await runTool(tool, owner, 'export DISPOSE_MARK=kept; echo first')
      expect(first.exitCode).toBe(0)
      // When that agent is disposed,
      wiring.emit('agent/disposed', owner)
      expect(forget).toHaveBeenCalledWith(owner)
      expect(dispose).toHaveBeenCalledWith(owner, 'the owning agent was disposed')
      // Then the next call runs in a fresh shell without the earlier variables.
      const second = await runTool(tool, owner, 'echo "mark=${DISPOSE_MARK:-gone}"')
      expect(second.exitCode).toBe(0)
      expect(second.stdout).toContain('mark=gone')
    } finally {
      await wiring.disposeEffects()
    }
  })

  it('operator unloading the plugin stops idle collection, unregisters the tool, and closes every shell', async () => {
    // Given a registered plugin with a live shell,
    const stop = vi.spyOn(IdleReaper.prototype, 'stop')
    const disposeAll = vi.spyOn(ShellRegistry.prototype, 'disposeAll')
    const wiring = makeWiring()
    const owner = agent()
    try {
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 300, replacePwsh: false }), RUNTIME)
      const tool = wiring.tools[0] as ToolLike
      const first = await runTool(tool, owner, 'export UNLOAD_MARK=kept; echo first')
      expect(first.exitCode).toBe(0)
      // When the plugin unloads its effects,
      await wiring.disposeEffects()
      expect(stop).toHaveBeenCalled()
      expect(disposeAll).toHaveBeenCalledWith('the dsh-msys-bash plugin was unloaded')
      expect(wiring.unregistered.count).toBe(1)
      // Then the old shell is gone, and a new shell survives past any sweep window because the timer stopped.
      const second = await runTool(tool, owner, 'echo "old=${UNLOAD_MARK:-gone}"; export AFTER_UNLOAD=kept; echo set')
      expect(second.stdout).toContain('old=gone')
      await new Promise<void>(resolve => { setTimeout(resolve, 1300) })
      const third = await runTool(tool, owner, 'echo "after=${AFTER_UNLOAD:-gone}"')
      expect(third.stdout).toContain('after=kept')
      expect(third.notice).toBeUndefined()
    } finally {
      await wiring.disposeEffects()
    }
  })

  it('operator whose agent owns a running background job keeps the shell until that job settles', async () => {
    // Given a job registry reporting a running job owned by the agent,
    const idleDisposed = trackIdleDisposals()
    const wiring = makeWiring()
    const owner = agent()
    wiring.jobs.items = [{ owner: owner.id, status: 'running' }]
    try {
      registerMsysBash(wiring.ctx, resolveConfig({ idleTimeoutMs: 300, replacePwsh: false }), RUNTIME)
      const tool = wiring.tools[0] as ToolLike
      const first = await runTool(tool, owner, 'export JOB_MARK=kept; echo first')
      expect(first.exitCode).toBe(0)
      // When sweeps pass while the job still runs,
      await new Promise<void>(resolve => { setTimeout(resolve, 1300) })
      const second = await runTool(tool, owner, 'echo "mark=${JOB_MARK:-gone}"')
      expect(second.stdout).toContain('mark=kept')
      expect(second.notice).toBeUndefined()
      // And when the job completes, the reaper closes the shell and leaves the notice.
      wiring.jobs.items = [{ owner: owner.id, status: 'completed' }]
      await waitUntil(idleDisposed, 5000)
      const third = await runTool(tool, owner, 'echo "mark=${JOB_MARK:-gone}"')
      expect(third.stdout).toContain('mark=gone')
      expect(third.notice).toBe(idleStopNotice(300))
    } finally {
      await wiring.disposeEffects()
    }
  })
})
