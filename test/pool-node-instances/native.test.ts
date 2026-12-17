import { expect, test } from 'vitest'
import { runInlineTests } from '#test-utils'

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

test('reuses a process but isolates each file in a new Node.js environment', async () => {
  const { stderr, results } = await runInlineTests({
    'vitest.config.js': `
      import { nodeInstances } from '@vitest/pool-node-instances'
      export default { test: { pool: nodeInstances({ fallback: 'error' }), isolate: true, maxWorkers: 1 } }
    `,
    'first.test.js': isolated,
    'second.test.js': isolated,
  })
  expect(stderr).toBe('')
  expect(results.map((file) => file.state())).toEqual(['passed', 'passed'])
  const pids = results.flatMap((file) =>
    [...file.children.allTests()].map((testCase) => {
      const meta = testCase.meta()
      return 'pid' in meta ? meta.pid : undefined
    }),
  )
  expect(pids).toEqual([expect.any(Number), expect.any(Number)])
  expect(pids[0]).toBe(pids[1])
})
