// Like setup.cjs, for --import.
if (!process.env.VITEST_POOL_NODE_INSTANCES_HOST) throw new Error("PRELOAD-THROWS: an --import module throws")
