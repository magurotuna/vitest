// Throws in every fork. With node-instances, the child process loads this file
// first, with VITEST_POOL_NODE_INSTANCES_HOST set, so the file throws only in the
// Environment of each test file.
if (!process.env.VITEST_POOL_NODE_INSTANCES_HOST) throw new Error("PRELOAD-THROWS: a --require module throws")
