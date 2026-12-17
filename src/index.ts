import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-tools'
import { Config, resolveConfig, type MsysBashConfig, type MsysBashConfigInput } from './config.ts'
import { IdleReaper } from './idle.ts'
import { installPwshReplacement } from './pwsh-replacement.ts'
import { prepareRuntime, type RuntimeReady, type HostPlatform } from './runtime.ts'
import { ShellRegistry, sweepOrphanShellTempDirs } from './shell.ts'
import { buildMsysBashTool, readJobRegistry } from './tool.ts'

export { BACKGROUND_JOB_KIND, startBackgroundJob } from './background.ts'
export type {
  BackgroundCommand,
  JobHandleLike,
  JobHooksLike,
  JobOutcomeLike,
  JobOutputSourceLike,
  JobRegistryLike,
  JobSourceReadLike,
} from './background.ts'

export { Config }
export type { MsysBashConfig, MsysBashConfigInput }
export {
  CONFIG_DEFAULTS,
  DEFAULT_DESCRIPTION,
  DEFAULT_ENABLE_RUN_IN_BACKGROUND,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_REPLACE_PWSH,
  IDLE_TIMEOUT_MAX_MS,
  IDLE_TIMEOUT_MIN_MS,
  validateConfig,
} from './config.ts'
export {
  IdleReaper,
  idleStopNotice,
  type IdleActivityHook,
  type IdleReaperOptions,
  type IdleShellControl,
} from './idle.ts'
export {
  HOST_PWSH_TOOL,
  SERVING_MODE,
  installPwshReplacement,
  type PwshReplacementOptions,
  type ScopedRestrictor,
  type SessionPolicyReader,
} from './pwsh-replacement.ts'
export { MSYS_BASH_TOOL, renderResult, readJobRegistry, stripTerminalEscapes, truncationNotice } from './tool.ts'
export type { RenderFacts } from './tool.ts'
export {
  createRemoteMsysBashRunner,
  remoteBashOutcomeValidator,
  remoteEnvironmentBash,
  type EnvironmentRegistryLike,
  type RemoteBashOutcome,
  type RemoteBashRequest,
  type RemoteEnvironmentContextLike,
  type RemoteForegroundResult,
  type RemoteMsysBashRunner,
} from './environment.ts'
export {
  SHELL_TEMP_PREFIX,
  ShellRegistry,
  ShellUnavailableError,
  removeShellTempDir,
  shellArgv,
  shellEnvironment,
  shellTempDir,
  sweepOrphanShellTempDirs,
  type ShellTempSweep,
  type ShellTempSweepOptions,
} from './shell.ts'
export { buildFrame, markerFor, parseFrame } from './protocol.ts'
export {
  CACHE_DIR_PARTS,
  CACHE_STAGING_PREFIX,
  ISOLATED_CACHE_DIR_PARTS,
  RUNTIME_ROOT_ENV,
  bashIn,
  bashPath,
  binIn,
  cacheRoot,
  isolatedCacheRoot,
  parseChecksums,
  payloadKey,
  prepareRuntime,
  resolveRuntime,
  runtimeRoot,
  shIn,
  shPath,
  verifyPayload,
  verifyPayloadRoot,
  type CopyTree,
  type PrepareRuntimeOptions,
} from './runtime.ts'

/** Also the loader row id; loader id collisions are resolved silently. */
export const name = 'dsh-msys-bash'

export const inject = ['tools', 'subprocess']

/** Install pwsh replacement only here so a rejected mount never changes the host shell surface. */
export function registerMsysBash(ctx: Context, config: MsysBashConfig, runtime: RuntimeReady): void {
  const shells = new ShellRegistry(ctx.subprocess)
  const idle = config.idleTimeoutMs > 0
    ? new IdleReaper({
        idleTimeoutMs: config.idleTimeoutMs,
        shells,
        jobs: () => readJobRegistry(ctx),
        warn: (message: string) => { ctx.logger?.warn?.(message) },
      })
    : undefined
  const tool = buildMsysBashTool(ctx, config, runtime, shells, idle)

  ctx.effect(() => {
    const unregister = ctx.tools.register(tool)
    return async () => {
      idle?.stop()
      unregister()
      // Unload must terminate every shell process.
      await shells.disposeAll('the dsh-msys-bash plugin was unloaded')
    }
  }, 'dsh-msys-bash: msys_bash tool and its persistent shells')

  // The agent object keys the shell so every session-ending path disposes it.
  ctx.on('agent/disposed', ({ agent }) => {
    idle?.forget(agent)
    void shells.dispose(agent, 'the owning agent was disposed')
  })

  if (idle !== undefined) {
    ctx.effect(() => {
      idle.start()
      return () => { idle.stop() }
    }, 'dsh-msys-bash: idle persistent shell collection')
    // New messages, turns, and inbox insertions all reset the idle countdown.
    ctx.on('agent/status', ({ agent }) => { idle.touch(agent) })
    ctx.on('agent/inbox/inserted', ({ agent }) => { idle.touch(agent) })
  }

  if (config.replacePwsh) installPwshReplacement(ctx)
}

export function apply(ctx: Context, config?: MsysBashConfigInput): void {
  const host: HostPlatform = { platform: process.platform, arch: process.arch }
  // Publish outside the package: Windows cannot rename a directory while its shell executable runs.
  const runtime = prepareRuntime({
    host,
    warn: (message: string) => { ctx.logger?.warn?.('dsh-msys-bash: ' + message) },
  })
  if ('code' in runtime) {
    // No PATH fallback exists, so a failed payload must leave the tool absent.
    ctx.logger?.warn?.('dsh-msys-bash: msys_bash was not mounted (' + runtime.code + '): ' + runtime.message)
    return
  }
  let resolved: MsysBashConfig
  try {
    resolved = resolveConfig(config)
  } catch (error) {
    ctx.logger?.error?.('dsh-msys-bash: ' + (error instanceof Error ? error.message : String(error)))
    throw error
  }
  /**
   * Temp directory names carry their owning pid, so startup can reclaim only directories whose owner is gone.
   * The sweep is detached because leftover temp data must not block mounting.
   */
  void sweepOrphanShellTempDirs().then((sweep) => {
    if (sweep.removed.length > 0) {
      ctx.logger?.info?.('dsh-msys-bash: reclaimed ' + sweep.removed.length.toString()
        + ' orphaned shell temp directories left by earlier runs')
    }
    if (sweep.failed.length > 0) {
      ctx.logger?.warn?.('dsh-msys-bash: ' + sweep.failed.length.toString()
        + ' orphaned shell temp directories could not be reclaimed and will be retried on the next start: '
        + sweep.failed.join(', '))
    }
  }, (error: unknown) => {
    ctx.logger?.warn?.('dsh-msys-bash: the orphaned shell temp directory sweep failed: '
      + (error instanceof Error ? error.message : String(error)))
  })
  // A registry refusal must not escape apply and abort host boot.
  try {
    registerMsysBash(ctx, resolved, runtime)
  } catch (error) {
    ctx.logger?.error?.('dsh-msys-bash: msys_bash could not be registered: '
      + (error instanceof Error ? error.message : String(error)))
  }
}
