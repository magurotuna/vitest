import type { NodeInstancesOptions } from '@vitest/pool-node-instances'
import type { PoolOptions, Vitest } from 'vitest/node'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { nodeInstances } from '@vitest/pool-node-instances'
import { expect, test } from 'vitest'
import { createVitest } from 'vitest/node'
import { runInlineTests, useTmpFS } from '#test-utils'
import { NodeInstancesPoolWorker } from '../../../packages/pool-node-instances/src/pool.ts'
import { detect } from '../../../packages/pool-node-instances/src/support.ts'

interface SharedPoolState {
  allHosts: Set<{ child: { pid?: number; kill: (signal?: NodeJS.Signals) => boolean } }>
  registries: WeakMap<object, { waiters: unknown[] }>
}

function getShared(): SharedPoolState | undefined {
  return (globalThis as Record<symbol, SharedPoolState | undefined>)[
    Symbol.for('@vitest/pool-node-instances')
  ]
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      return false
    }
    throw error
  }
}

async function closeAndAssertNoHosts(vitest: Vitest): Promise<void> {
  const pids = [...(getShared()?.allHosts ?? [])]
    .map((host) => host.child.pid)
    .filter((pid): pid is number => typeof pid === 'number')
  expect(pids.length).toBeGreaterThan(0)
  const closed = await Promise.race([vitest.close().then(() => true), delay(10_000, false)])
  expect(closed).toBe(true)
  expect(pids.filter((pid) => isPidAlive(pid))).toEqual([])
}

test('reuses a process and isolates each file in a new Node.js environment', async () => {
  const isolated = `
    import { expect, test } from 'vitest'
    test('isolated', ({ task }) => {
      expect(process.env.VITEST_INSTANCE_MARKER).toBeUndefined()
      expect(globalThis.instanceMarker).toBeUndefined()
      process.env.VITEST_INSTANCE_MARKER = 'set'
      globalThis.instanceMarker = true
      task.meta.pid = process.pid
    })
  `
  const { stderr, results, ctx } = await runInlineTests(
    {
      'first.test.js': isolated,
      'second.test.js': isolated,
    },
    {
      config: false,
      pool: nodeInstances({ fallback: 'error' }),
      isolate: true,
      maxWorkers: 1,
    },
  )
  await ctx?.close()
  expect(stderr).toBe('')
  expect(results.map((file) => file.state())).toEqual(['passed', 'passed'])
  const pids = results.flatMap((file) =>
    [...file.children.allTests()].map((tc) => {
      const meta = tc.meta()
      return 'pid' in meta ? meta.pid : undefined
    }),
  )
  expect(pids).toEqual([expect.any(Number), expect.any(Number)])
  expect(pids[0]).toBe(pids[1])
})

test.each([
  ['host', 'The child process did not start in time'],
  ['environment', 'The child process did not create the environment in time'],
  ['teardown', ''],
])('releases the worker slot after a blocked %s', async (phase, message) => {
  const support = detect()
  if ('reason' in support) {
    throw new Error(support.reason)
  }
  const fs = useTmpFS(
    {
      'block.cjs': `
        const host = Boolean(process.env.VITEST_POOL_NODE_INSTANCES_HOST)
        function block() {
          require('node:fs').writeFileSync(process.env.PID_FILE, String(process.pid))
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
        }
        if (process.env.BLOCK_PHASE === 'teardown') {
          if (!host) setImmediate(block)
        } else if (host === (process.env.BLOCK_PHASE === 'host')) {
          block()
        }
      `,
    },
    false,
  )
  const ctx = await createVitest('test', { config: false, watch: false, maxWorkers: 1 })
  const pidFile = join(fs.root, 'pid')
  const options: PoolOptions = {
    project: ctx.getRootProject(),
    distPath: ctx.distPath,
    method: 'run',
    environment: { name: 'node', options: null },
    env: { ...process.env, BLOCK_PHASE: phase, PID_FILE: pidFile },
    execArgv: ['--require', join(fs.root, 'block.cjs')],
  }
  const context = {
    addon: support.addon,
    hostScript: join(import.meta.dirname, '../../../packages/pool-node-instances/dist/host.cjs'),
    startTimeout: 2500,
    stopTimeout: 250,
    snapshot: false,
    resolveCache: true,
    inspector: false,
    memoryLimit: undefined,
  }
  try {
    const worker = new NodeInstancesPoolWorker(options, context)
    if (phase === 'teardown') {
      await worker.start()
      await expect.poll(() => existsSync(pidFile)).toBe(true)
      worker.send({ __vitest_worker_request__: true, type: 'stop' })
    } else {
      await expect(worker.start()).rejects.toThrow(message)
    }
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await expect.poll(() => isPidAlive(pid), { timeout: 4000 }).toBe(false)
    const next = new NodeInstancesPoolWorker({ ...options, execArgv: [] }, context)
    await next.start()
    await next.stop()
  } finally {
    await ctx.close()
  }
})

test('close() terminates all child processes across active, waiting, SIGTERM-ignoring, and cpu-prof runs', async () => {
  const slowFree = `
    import { pbkdf2 } from 'node:crypto'
    import { existsSync, writeFileSync } from 'node:fs'
    import { test } from 'vitest'
    test('slow free', () => {
      const marker = process.env.NODE_INSTANCES_CLOSE_MARKER
      if (existsSync(marker)) return
      writeFileSync(marker, '')
      pbkdf2('a', 'b', 2_000_000, 64, 'sha512', () => {})
    })
  `
  const fs = useTmpFS(
    {
      'fast.test.ts': `import { test } from 'vitest'\ntest('fast', () => {})\n`,
      'slow.test.ts': `
        import { writeFileSync } from 'node:fs'
        import { test } from 'vitest'
        test('slow', async () => {
          writeFileSync(process.env.NODE_INSTANCES_CLOSE_MARKER, '')
          await new Promise((r) => setTimeout(r, 2000))
        })
      `,
      'slow-free-1.test.ts': slowFree,
      'slow-free-2.test.ts': slowFree,
      'ignore-sigterm.cjs': `process.on('SIGTERM', () => {})\n`,
    },
    false,
  )

  const create = (
    include: string,
    poolOpts: NodeInstancesOptions = {},
    extra: Record<string, unknown> = {},
  ) =>
    createVitest('test', {
      root: fs.root,
      config: false,
      watch: false,
      reporters: [],
      include: [include],
      pool: nodeInstances({ fallback: 'error', ...poolOpts }),
      ...extra,
    })

  // 1. Two normal consecutive runs
  for (let run = 1; run <= 2; run++) {
    const vitest = await create('fast.test.ts')
    await vitest.start()
    await closeAndAssertNoHosts(vitest)
  }

  // 2. While a test file is actively running
  {
    const marker = join(fs.root, 'slow-started')
    const vitest = await create(
      'slow.test.ts',
      {},
      { env: { NODE_INSTANCES_CLOSE_MARKER: marker } },
    )
    const running = vitest.start().catch(() => {})
    await expect.poll(() => existsSync(marker), { timeout: 10_000 }).toBe(true)
    await closeAndAssertNoHosts(vitest)
    await running
  }

  // 3. While a second file waits in registry.waiters during slow free()
  {
    const marker = join(fs.root, 'slow-free-started')
    const vitest = await create(
      'slow-free-*.test.ts',
      {},
      { maxWorkers: 1, env: { NODE_INSTANCES_CLOSE_MARKER: marker } },
    )
    const running = vitest.start().catch(() => {})
    await expect
      .poll(() => (getShared()?.registries.get(vitest)?.waiters.length ?? 0) > 0, {
        timeout: 10_000,
      })
      .toBe(true)
    await closeAndAssertNoHosts(vitest)
    expect(getShared()?.allHosts.size ?? 0).toBe(0)
    await running
    const passed = vitest.state.getFiles().filter((file) => file.result?.state === 'pass').length
    expect(passed).toBe(2)
  }

  // 4. Child ignores SIGTERM (both normal and memoryLimit-recycled)
  const preload = join(fs.root, 'ignore-sigterm.cjs')
  for (const memoryLimit of [undefined, 1]) {
    const vitest = await create(
      'fast.test.ts',
      { memoryLimit },
      { execArgv: ['--require', preload] },
    )
    await vitest.start()
    await closeAndAssertNoHosts(vitest)
  }

  // 5. Active worker closed without worker.stop() (e.g. teardown timeout)
  {
    const pool = nodeInstances({ fallback: 'error' })
    const vitest = await createVitest('test', {
      root: fs.root,
      config: false,
      watch: false,
      reporters: [],
      include: ['fast.test.ts'],
      pool,
    })
    const worker = pool.createPoolWorker({
      project: vitest.getRootProject(),
      distPath: vitest.distPath,
      method: 'run',
      environment: { name: 'node', options: null },
      env: process.env,
      execArgv: ['--require', preload],
    })
    await worker.start()
    await closeAndAssertNoHosts(vitest)
  }

  // 6. --cpu-prof writes profile on SIGTERM
  if (process.platform !== 'win32') {
    const profDir = join(fs.root, 'prof')
    const vitest = await create(
      'fast.test.ts',
      {},
      { execArgv: ['--cpu-prof', `--cpu-prof-dir=${profDir}`] },
    )
    await vitest.start()
    await closeAndAssertNoHosts(vitest)
    expect(readdirSync(profDir).length).toBeGreaterThan(0)
  }
})
