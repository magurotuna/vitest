import { nodeInstances } from '@vitest/pool-node-instances'
import { expect, test } from 'vitest'

test('uses forks when the native pool is disabled unless fallback is forbidden', () => {
  const previous = process.env.VITEST_POOL_NODE_INSTANCES
  process.env.VITEST_POOL_NODE_INSTANCES = '0'
  try {
    expect(nodeInstances().name).toBe('forks')
    expect(() => nodeInstances({ fallback: 'error' })).toThrow('VITEST_POOL_NODE_INSTANCES=0')
  } finally {
    if (previous === undefined) {
      delete process.env.VITEST_POOL_NODE_INSTANCES
    } else {
      process.env.VITEST_POOL_NODE_INSTANCES = previous
    }
  }
})
