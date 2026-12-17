import type { PoolContext } from '../../../packages/pool-node-instances/src/pool.ts'
import { spawn } from 'node:child_process'
import { generateKeySync } from 'node:crypto'
import { once } from 'node:events'
import { totalmem } from 'node:os'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { serializeMessage } from '../../../packages/pool-node-instances/src/ipc.ts'
import { availableMemory } from '../../../packages/pool-node-instances/src/memory-limit.ts'
import {
  NodeInstancesPoolWorker,
  Host,
  defaultMemoryLimit,
  hostKey,
  usesInspectorCoverage,
} from '../../../packages/pool-node-instances/src/pool.ts'

// A child process can close its channel before it exits: on Windows, the
// pipe breaks while the child process exits. A request must then reject, and
// must not become an 'error' event that nobody listens to.
test('a request to a child process that closed its channel rejects', async () => {
  const child = spawn(
    process.execPath,
    ['-e', 'process.disconnect(); setTimeout(() => {}, 10_000)'],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  )
  try {
    await once(child, 'disconnect')
    const host = new Host(child, 'key', {
      hosts: new Set(),
      idle: [],
      waiters: [],
      limit: 1,
      starting: 0,
      memoryLimit: 0,
      closed: false,
      inRun: false,
      run: 0,
    })
    await expect(host.request('free', 1, 'freed')).rejects.toMatchObject({
      code: 'ERR_IPC_CHANNEL_CLOSED',
    })
    const errors: Error[] = []
    host.events.on('error', (error) => errors.push(error))
    const pipeError = Object.assign(new Error('pipe closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' })
    host.onError(pipeError)
    expect(errors).toEqual([])
    await expect.poll(() => errors, { timeout: 4000 }).toEqual([pipeError])
  } finally {
    child.kill()
  }
})

// Vitest sends a cancel (for example with --bail) to every worker, also to one
// that still waits for a child process.
test('a message before the worker has a child process does not throw', () => {
  const worker = new NodeInstancesPoolWorker({} as never, {} as never)
  expect(() => worker.send({} as never)).not.toThrow()
})

test('deserialize decodes serialized messages and keeps non-byte values as they are', () => {
  const worker = new NodeInstancesPoolWorker({} as never, {} as never)
  const key = Object.assign(generateKeySync('hmac', { length: 128 }), { tag: 'hmac' })
  const decoded = worker.deserialize(
    serializeMessage({
      buf: Buffer.from('cafebabe', 'hex'),
      bytes: new Uint8Array([1, 2, 3]),
      env: process.env,
      key,
    }),
  ) as { buf: Buffer; bytes: Uint8Array; env: Record<string, string>; key: { tag: string } }
  expect(Buffer.isBuffer(decoded.buf)).toBe(true)
  expect(decoded.buf.buffer).toBeInstanceOf(ArrayBuffer)
  expect(decoded.buf.toString('hex')).toBe('cafebabe')
  expect(Buffer.isBuffer(decoded.bytes)).toBe(false)
  expect(decoded.bytes.buffer).toBeInstanceOf(ArrayBuffer)
  expect(decoded.bytes).toEqual(new Uint8Array([1, 2, 3]))
  expect(Object.getPrototypeOf(decoded.env)).toBe(Object.prototype)
  expect(decoded.key).toEqual({ tag: 'hmac' })

  const plain = { type: 'started' }
  expect(worker.deserialize(plain)).toBe(plain)
})

describe('usesInspectorCoverage', () => {
  const poolOptions = (coverage: unknown) =>
    ({ project: { vitest: { config: { coverage } } } }) as never

  test('is true only when coverage is enabled with a provider other than istanbul', () => {
    expect(usesInspectorCoverage(poolOptions(undefined))).toBe(false)
    expect(usesInspectorCoverage(poolOptions({ enabled: false, provider: 'v8' }))).toBe(false)
    expect(usesInspectorCoverage(poolOptions({ enabled: true, provider: 'istanbul' }))).toBe(false)
    expect(usesInspectorCoverage(poolOptions({ enabled: true, provider: 'v8' }))).toBe(true)
    expect(usesInspectorCoverage(poolOptions({ enabled: true, provider: 'custom' }))).toBe(true)
  })
})

describe('defaultMemoryLimit', () => {
  const total = 8 * 2 ** 30
  const project = (
    projectConfig: { maxWorkers?: number } = {},
    vitestConfig: { maxWorkers?: number; watch?: boolean } = {},
  ) => ({ config: projectConfig, vitest: { config: vitestConfig } }) as never

  test('uses the maxWorkers of the project over the root maxWorkers', () => {
    expect(
      defaultMemoryLimit(project({ maxWorkers: 8 }, { maxWorkers: 2 }), undefined, total, 16),
    ).toBe(2 ** 30)
    expect(
      defaultMemoryLimit(project({ maxWorkers: 2 }, { maxWorkers: 8 }), undefined, total, 16),
    ).toBe(4 * 2 ** 30)
  })

  test('falls back to the root maxWorkers or the CPU count when the project maxWorkers is unset', () => {
    expect(defaultMemoryLimit(project({}, { maxWorkers: 4 }), undefined, total, 16)).toBe(
      2 * 2 ** 30,
    )
    expect(defaultMemoryLimit(project({}, { watch: false }), undefined, total, 9)).toBe(2 ** 30)
    expect(defaultMemoryLimit(project({}, { watch: false }), undefined, total, 1)).toBe(total)
  })

  test('uses half of the available memory and the watch-mode worker count in watch mode', () => {
    expect(defaultMemoryLimit(project({}, { watch: true }), undefined, total, 8)).toBe(2 ** 30)
    expect(defaultMemoryLimit(project({}, { watch: true }), undefined, total, 1)).toBe(4 * 2 ** 30)
    expect(
      defaultMemoryLimit(
        project({ maxWorkers: 2 }, { maxWorkers: 8, watch: true }),
        undefined,
        total,
        8,
      ),
    ).toBe(2 * 2 ** 30)
  })

  test('uses process.constrainedMemory() when it is lower than the system memory', () => {
    expect(defaultMemoryLimit(project({ maxWorkers: 4 }), 2 * 2 ** 30, total, 8)).toBe(
      0.5 * 2 ** 30,
    )
    expect(defaultMemoryLimit(project({ maxWorkers: 4 }), 2 ** 64, total, 8)).toBe(2 * 2 ** 30)
    expect(defaultMemoryLimit(project({ maxWorkers: 4 }), 0, total, 8)).toBe(2 * 2 ** 30)
    expect(defaultMemoryLimit(project({ maxWorkers: 4 }), 0, 0, 8)).toBe(Number.POSITIVE_INFINITY)
    expect(defaultMemoryLimit(project({ maxWorkers: 4 }))).toBe(
      availableMemory(process.constrainedMemory?.(), totalmem()) / 4,
    )
  })
})

describe('hostKey', () => {
  beforeEach(() => {
    vi.stubEnv('VITEST_POOL_NODE_INSTANCES_INSPECTOR', '')
  })

  const poolOptions = (
    overrides: { execArgv?: string[]; env?: Record<string, string>; coverage?: unknown } = {},
  ) =>
    ({
      execArgv: overrides.execArgv ?? [],
      env: overrides.env ?? {},
      project: { vitest: { config: { coverage: overrides.coverage } } },
    }) as never

  const context = (overrides: Partial<PoolContext> = {}): PoolContext => ({
    addon: '/pkg-a/node_instances.node',
    snapshot: true,
    memoryLimit: undefined,
    inspector: false,
    resolveCache: true,
    ...overrides,
  })

  test('separates hosts with and without the startup snapshot', () => {
    expect(hostKey(poolOptions(), context({ snapshot: true }))).not.toBe(
      hostKey(poolOptions(), context({ snapshot: false })),
    )
    expect(
      hostKey(poolOptions({ execArgv: ['--expose-gc'] }), context({ snapshot: true })),
    ).not.toBe(hostKey(poolOptions({ execArgv: ['--expose-gc'] }), context({ snapshot: false })))
  })

  test('uses the effective snapshot setting when flags turn off the snapshot blob', () => {
    const unsupportedArgv = poolOptions({ execArgv: ['--experimental-eventsource'] })
    expect(hostKey(unsupportedArgv, context({ snapshot: true }))).toBe(
      hostKey(unsupportedArgv, context({ snapshot: false })),
    )

    const unsupportedNodeOptions = poolOptions({
      env: { NODE_OPTIONS: '--no-experimental-global-navigator' },
    })
    expect(hostKey(unsupportedNodeOptions, context({ snapshot: true }))).toBe(
      hostKey(unsupportedNodeOptions, context({ snapshot: false })),
    )
  })

  test('separates hosts from different package copies', () => {
    expect(hostKey(poolOptions(), context({ addon: '/pkg-a/node_instances.node' }))).not.toBe(
      hostKey(poolOptions(), context({ addon: '/pkg-b/node_instances.node' })),
    )
    expect(hostKey(poolOptions(), context({ hostScript: '/pkg-a/host.cjs' }))).not.toBe(
      hostKey(poolOptions(), context({ hostScript: '/pkg-b/host.cjs' })),
    )
  })

  test('separates execArgv, env, inspector, coverage, and resolveCache, and ignores memoryLimit', () => {
    const base = hostKey(poolOptions(), context())
    expect(hostKey(poolOptions({ execArgv: ['--expose-gc'] }), context())).not.toBe(base)
    expect(hostKey(poolOptions({ env: { A: '1' } }), context())).not.toBe(base)
    expect(hostKey(poolOptions(), context({ inspector: true }))).not.toBe(base)
    expect(
      hostKey(poolOptions({ coverage: { enabled: true, provider: 'v8' } }), context()),
    ).not.toBe(base)
    expect(hostKey(poolOptions(), context({ resolveCache: false }))).not.toBe(base)
    expect(hostKey(poolOptions(), context({ memoryLimit: 1024 }))).toBe(base)
  })

  test('serializes each env and execArgv object once and matches equal objects across runs', () => {
    let envSerializations = 0
    const env = {
      A: '1',
      toJSON() {
        envSerializations++
        return { A: '1' }
      },
    }
    const execArgv = ['--conditions=dev']
    const first = hostKey(poolOptions({ execArgv, env: env as never }), context())
    expect(hostKey(poolOptions({ execArgv, env: env as never }), context())).toBe(first)
    expect(envSerializations).toBe(1)
    expect(
      hostKey(poolOptions({ execArgv: ['--conditions=dev'], env: { A: '1' } }), context()),
    ).toBe(first)
    expect(
      hostKey(poolOptions({ execArgv: ['--conditions=dev'], env: { A: '2' } }), context()),
    ).not.toBe(first)
  })
})
