import { spawn, type ChildProcess } from 'node:child_process'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
  SubprocessRuntime,
} from '@deepseek-ai/dsh-subprocess'
import { bashPath } from '../../src/runtime.ts'

/** Real Windows x64 hosts with the vendored payload can spawn the pinned bash. */
export const RUNNABLE = process.platform === 'win32' && process.arch === 'x64'

class Collected {
  private text = ''

  reader(): { readFrom(offset: number): { text: string, nextOffset: number, lossy: boolean } } {
    return {
      readFrom: (offset: number) => ({ text: this.text.slice(offset), nextOffset: this.text.length, lossy: false }),
    }
  }

  push(chunk: string): void {
    this.text += chunk
  }
}

/** Minimal SubprocessRuntime that spawns real bash children and captures their streams. */
export function createSubprocessRuntime(): SubprocessRuntime {
  let live: ChildProcess | undefined
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env } as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      live = child
      const out = new Collected()
      const err = new Collected()
      child.stdout?.on('data', (chunk: Buffer) => { out.push(chunk.toString()) })
      child.stderr?.on('data', (chunk: Buffer) => { err.push(chunk.toString()) })
      if (typeof spec.stdio.stdin === 'object') child.stdin?.end(spec.stdio.stdin.data)
      const done = new Promise<SubprocessOutcome>(resolve => {
        child.on('close', code => { resolve({ exitCode: code, signal: null }) })
      })
      return {
        stdin: child.stdin ?? undefined,
        stdout: child.stdout ?? undefined,
        stderr: child.stderr ?? undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: (offset: number) => out.reader().readFrom(offset) },
          stderr: { readFrom: (offset: number) => err.reader().readFrom(offset) },
        },
        done,
        terminate: () => { child.kill() },
        waitForExit: async () => {
          await done
          return true
        },
      } as unknown as SubprocessHandle
    },
    resolveExecutable: async () => bashPath(),
    terminalEnvironment: async () => ({ platform: 'windows' as const }),
    spawnTerminal: () => { throw new Error('msys_bash never allocates a terminal') },
    get live(): ChildProcess | undefined { return live },
  } as unknown as SubprocessRuntime
}
