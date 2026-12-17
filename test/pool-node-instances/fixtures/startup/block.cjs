// Node runs this preload first in the host, then in each new environment.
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
