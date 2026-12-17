import { nodeInstances } from "@vitest/pool-node-instances"

// POOL=node-instances | forks | threads | vmForks
// NODE_INSTANCES_FALLBACK=error makes a run fail if it cannot use node-instances.
export function pool(options) {
  const name = process.env.POOL || "forks"
  return name === "node-instances" ? nodeInstances({ fallback: process.env.NODE_INSTANCES_FALLBACK || "forks", ...options }) : name
}
