import { expect, test } from "vitest"
import { observeLoads, recordPid, requireFromHere, usesNodeInstances } from "./observe.ts"

recordPid()

test("reuses upgraded typeless entries on require()", async () => {
  const hit = usesNodeInstances ? true : undefined
  const { loads } = await observeLoads(() => {
    expect(requireFromHere("typeless/upgrade-cjs.js")).toEqual({ kind: "upgrade-cjs" })
    expect({ ...requireFromHere("typeless/upgrade-esm.js") }).toEqual({ kind: "upgrade-esm" })
  })
  expect(loads).toEqual([
    { url: "typeless/upgrade-cjs.js", format: usesNodeInstances ? "commonjs" : undefined, shortCircuit: hit },
    { url: "typeless/upgrade-esm.js", format: usesNodeInstances ? "module" : undefined, shortCircuit: hit },
  ])
})
