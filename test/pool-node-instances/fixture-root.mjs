import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// CLI fixtures create files, build addons, and change dependencies between runs.
export function fixtureRoot() {
  const root = mkdtempSync(join(import.meta.dirname, '.pool-run-'))
  process.once('exit', () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  cpSync(join(import.meta.dirname, 'fixtures'), join(root, 'fixtures'), { recursive: true })
  return root
}
