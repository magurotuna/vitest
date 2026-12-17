import { test as base } from "vitest"

declare global {
  var __nodeInstancesFiles: number | undefined
}

// Each test file adds 1. With isolate: false, the files of a worker share
// globalThis.
export function countFile(): number {
  globalThis.__nodeInstancesFiles = (globalThis.__nodeInstancesFiles ?? 0) + 1
  return globalThis.__nodeInstancesFiles
}

// The number of files at the time that the worker fixture was set up. The
// object syntax also works on Vitest 4.
export const test = base.extend({
  setUpAt: [async ({}, use) => use(globalThis.__nodeInstancesFiles), { scope: "worker" }],
})
