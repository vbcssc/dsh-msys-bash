import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type {
  JobOutcomeLike,
  JobRegistryLike,
  JobSpecLike,
  JobViewLike,
} from '../src/background.ts'
import { IdleReaper, idleStopNotice } from '../src/idle.ts'
import { ShellRegistry } from '../src/shell.ts'
import { bashPath, binDir } from '../src/runtime.ts'
import { buildMsysBashTool } from '../src/tool.ts'
import { resolveConfig } from '../src/config.ts'
import { createSubprocessRuntime, RUNNABLE } from './shared/subprocess-runtime.ts'

interface ShellToolValue {
  stdout: string
  stderr: string
  exitCode: number
  notice?: string
  jobId?: string
}

interface RecordedJob {
  readonly id: string
  readonly owner?: string
  status: string
  readonly spec: JobSpecLike
  outcome?: JobOutcomeLike
}

/** In-memory registry that drives the real background process through the same job contract as the host. */
class MemoryJobRegistry implements JobRegistryLike {
  readonly records: RecordedJob[] = []
  private counter = 0

  start(spec: JobSpecLike): string {
    const id = 'test-job-' + (++this.counter).toString()
    const record: RecordedJob = {
      id,
      ...(spec.owner === undefined ? {} : { owner: spec.owner }),
      status: 'running',
      spec,
    }
    this.records.push(record)
    const hooks = spec.run({ id, append: () => {} })
    void hooks.done.then((outcome) => {
      record.outcome = outcome
      record.status = outcome.status
    })
    return id
  }

  list(caller?: string): readonly JobViewLike[] {
    return this.records
      .filter(record => caller === undefined || record.owner === caller)
      .map(record => ({
        kind: 'msys-bash',
        ...(record.owner === undefined ? {} : { owner: record.owner }),
        status: record.status,
      }))
  }

  outputOf(id: string): string {
    const record = this.records.find(entry => entry.id === id)
    if (record === undefined) return ''
    return (record.spec.output ?? []).map(source => source.read(0).text).join('')
  }
}

function toolContext(jobs?: JobRegistryLike): Context {
  const policy = { mode: 'danger-full-access', workspaceRoot: process.cwd() }
  return {
    get: (name: string) => {
      if (name === 'sandboxPolicy') return { resolve: () => policy }
      if (name === 'jobs') return jobs
      return undefined
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    subprocess: createSubprocessRuntime(),
  } as unknown as Context
}

function agent() {
  return { id: 'session-live', status: 'idle', session: { header: { cwd: process.cwd() } } }
}

const BUDGET = { stdoutBytes: 64 * 1024, stderrBytes: 16 * 1024, timeoutMs: 20_000 }

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition was not reached within ' + timeoutMs.toString() + ' ms')
    await new Promise<void>(resolve => { setTimeout(resolve, 25) })
  }
}

describe.skipIf(!RUNNABLE)('idle shell collection over the real payload', () => {
  it('operator leaving a live tool shell idle gets a fresh shell and the state-loss notice on the next call', async () => {
    // Given a tool wired to a real shell and a short idle reaper,
    const shells = new ShellRegistry(createSubprocessRuntime())
    const reaper = new IdleReaper({ idleTimeoutMs: 400, checkIntervalMs: 50, shells, now: () => Date.now() })
    const tool = buildMsysBashTool(
      toolContext(),
      resolveConfig({ idleTimeoutMs: 400 }),
      { bash: bashPath(), bin: binDir() },
      shells,
      reaper,
    )
    const owner = agent()
    let disposalFinished = false
    const originalDispose = shells.dispose.bind(shells)
    shells.dispose = async (target, reason) => {
      await originalDispose(target, reason)
      disposalFinished = true
    }
    try {
      const first = await tool.execute({ command: 'export IDLE_MARK=kept; echo first' }, { agent: owner } as never) as ShellToolValue
      expect(first.exitCode).toBe(0)
      expect(first.stdout.trim()).toBe('first')
      expect(shells.has(owner)).toBe(true)
      // When the shell sits idle past the timeout with the periodic reaper running,
      reaper.touch(owner)
      reaper.start()
      await waitUntil(() => disposalFinished, 5000)
      reaper.stop()
      // Then the next call gets a fresh shell carrying the one-shot state-loss notice.
      const second = await tool.execute(
        { command: 'echo "mark=${IDLE_MARK:-gone}"; echo second' },
        { agent: owner } as never,
      ) as ShellToolValue
      expect(second.exitCode).toBe(0)
      expect(second.stdout).toContain('mark=gone')
      expect(second.stdout).toContain('second')
      expect(second.notice).toBe(idleStopNotice(400))
      expect(reaper.takeNotice(owner)).toBeUndefined()
    } finally {
      reaper.stop()
      await shells.disposeAll('test teardown')
    }
  })

  it('operator whose real shell still has an async child keeps it past the timeout until that child stops', async () => {
    // Given a real persistent shell that started a long-running async child,
    const shells = new ShellRegistry(createSubprocessRuntime())
    const reaper = new IdleReaper({ idleTimeoutMs: 300, checkIntervalMs: 50, shells, now: () => Date.now() })
    const owner = agent()
    const runtime = { bash: bashPath(), bin: binDir() }
    try {
      const started = await shells.run(owner, runtime, process.cwd(), 'sleep 30 & bgpid=$!; echo started', BUDGET)
      expect(started.exitCode).toBe(0)
      reaper.touch(owner)
      reaper.start()
      // When several sweep intervals pass while that child runs,
      await new Promise<void>(resolve => { setTimeout(resolve, 700) })
      // Then the shell is still alive because the job-table probe reported the child.
      expect(shells.has(owner)).toBe(true)
      // And once the child is stopped and the idle window elapses, the reaper closes it.
      const stopped = await shells.run(owner, runtime, process.cwd(), 'kill "$bgpid" 2>/dev/null; wait "$bgpid" 2>/dev/null; echo stopped', BUDGET)
      expect(stopped.exitCode).toBe(0)
      reaper.touch(owner)
      let notice: string | undefined
      await waitUntil(() => {
        notice = reaper.takeNotice(owner)
        return notice !== undefined
      }, 5000)
      expect(notice).toBe(idleStopNotice(300))
    } finally {
      reaper.stop()
      await shells.disposeAll('test teardown')
    }
  })

  it('operator with a real background job running keeps the shell past the idle timeout and the job finishes untouched', async () => {
    // Given a tool wired to a real shell, an idle reaper, and a real background job registry,
    const shells = new ShellRegistry(createSubprocessRuntime())
    const jobs = new MemoryJobRegistry()
    const reaper = new IdleReaper({
      idleTimeoutMs: 300,
      checkIntervalMs: 50,
      shells,
      jobs: () => jobs,
      now: () => Date.now(),
    })
    const tool = buildMsysBashTool(
      toolContext(jobs),
      resolveConfig({ idleTimeoutMs: 300 }),
      { bash: bashPath(), bin: binDir() },
      shells,
      reaper,
    )
    const owner = agent()
    try {
      const first = await tool.execute({ command: 'export BG_SHELL_MARK=kept; echo first' }, { agent: owner } as never) as ShellToolValue
      expect(first.exitCode).toBe(0)
      const started = await tool.execute(
        { command: 'sleep 2; echo bg-survived', run_in_background: true },
        { agent: owner } as never,
      ) as ShellToolValue
      expect(started.jobId).toBeDefined()
      const jobId = started.jobId ?? ''
      // When the job runs while sweeps pass the idle timeout,
      reaper.touch(owner)
      reaper.start()
      await new Promise<void>(resolve => { setTimeout(resolve, 800) })
      // Then the shell stays alive and the background job is still running.
      expect(shells.has(owner)).toBe(true)
      expect(jobs.records[0]?.status).toBe('running')
      // And the job finishes by itself with exit code 0 and its real output.
      await waitUntil(() => jobs.records[0]?.status === 'completed', 8000)
      expect(jobs.records[0]?.outcome).toEqual({ status: 'completed', detail: 'exit code: 0' })
      expect(jobs.outputOf(jobId)).toContain('bg-survived')
      // Then once the job settles, the reaper closes the shell and the next call sees the notice.
      await waitUntil(() => !shells.has(owner), 5000)
      const second = await tool.execute(
        { command: 'echo "mark=${BG_SHELL_MARK:-gone}"' },
        { agent: owner } as never,
      ) as ShellToolValue
      expect(second.stdout).toContain('mark=gone')
      expect(second.notice).toBe(idleStopNotice(300))
    } finally {
      reaper.stop()
      await shells.disposeAll('test teardown')
    }
  })

  it('operator disposing the persistent shell while a real background job runs keeps that job alive to completion', async () => {
    // Given a live persistent shell and a real background job in its own process,
    const shells = new ShellRegistry(createSubprocessRuntime())
    const jobs = new MemoryJobRegistry()
    const tool = buildMsysBashTool(
      toolContext(jobs),
      resolveConfig({ idleTimeoutMs: 0 }),
      { bash: bashPath(), bin: binDir() },
      shells,
    )
    const owner = agent()
    try {
      const ready = await tool.execute({ command: 'echo ready' }, { agent: owner } as never) as ShellToolValue
      expect(ready.exitCode).toBe(0)
      const started = await tool.execute(
        { command: 'sleep 1; echo bg-still-alive', run_in_background: true },
        { agent: owner } as never,
      ) as ShellToolValue
      expect(started.jobId).toBeDefined()
      const jobId = started.jobId ?? ''
      expect(jobs.records[0]?.status).toBe('running')
      // When the persistent shell is torn down while that job runs,
      await shells.dispose(owner, 'the test disposed the persistent shell')
      expect(shells.has(owner)).toBe(false)
      // Then the independent background job still finishes with its output and a zero exit code.
      await waitUntil(() => jobs.records[0]?.status === 'completed', 8000)
      expect(jobs.records[0]?.outcome).toEqual({ status: 'completed', detail: 'exit code: 0' })
      expect(jobs.outputOf(jobId)).toContain('bg-still-alive')
    } finally {
      await shells.disposeAll('test teardown')
    }
  })
})
