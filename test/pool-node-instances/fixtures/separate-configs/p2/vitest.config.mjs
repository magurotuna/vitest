// Imports the pool by path, not from node_modules, so that Vite loads a
// separate copy of the pool module for each project config.
import { nodeInstances } from "../../../../../../packages/pool-node-instances/dist/index.js"

const pool = process.env.POOL === "node-instances" ? nodeInstances({ fallback: process.env.NODE_INSTANCES_FALLBACK || "forks" }) : process.env.POOL || "forks"

export default { test: { name: "p2", pool, env: { PROJECT: "2" } } }
