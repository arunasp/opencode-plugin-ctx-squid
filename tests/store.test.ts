// Runnable two ways:
//   node --experimental-strip-types --test tests/store.test.ts
//   bun test tests/store.test.ts
//
// Uses node:test/node:assert directly rather than bun:test so it runs
// under plain Node too — the plugin's own code (lib/store.ts,
// lib/estimate.ts) only touches node:fs/promises and node:path, both
// Bun-compatible, so this dual-runnable setup isn't fragile.

import { test } from "node:test"
import assert from "node:assert/strict"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ColdStore } from "../.opencode/plugins/lib/store.ts"
import { estimateTokens, hashArgs } from "../.opencode/plugins/lib/estimate.ts"

async function freshRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), "ctx-squid-test-"))
}

test("put/get round-trip returns exact content", async () => {
  const root = await freshRoot()
  const store = new ColdStore(root)
  await store.put("block-1", "read", "hash-a", "hello world", "/tmp/a.txt")
  const content = await store.get("block-1")
  assert.equal(content, "hello world")
})

test("get on unknown id returns undefined, not a throw", async () => {
  const root = await freshRoot()
  const store = new ColdStore(root)
  const content = await store.get("nonexistent")
  assert.equal(content, undefined)
})

test("markStaleByPath flags only blocks matching that path", async () => {
  const root = await freshRoot()
  const store = new ColdStore(root)
  await store.put("b1", "read", "h1", "content-a", "/tmp/a.txt")
  await store.put("b2", "read", "h2", "content-b", "/tmp/b.txt")
  const staled = await store.markStaleByPath("/tmp/a.txt")
  assert.deepEqual(staled, ["b1"])
  const stats = await store.stats()
  assert.equal(stats.staleBlocks, 1)
})

test("eviction respects cap and evicts stale blocks before fresh ones", async () => {
  const root = await freshRoot()
  // Tiny cap so we can force eviction with small strings.
  const store = new ColdStore(root, 40)
  await store.put("old", "read", "h1", "0123456789", "/tmp/old.txt") // 10 bytes
  await store.put("keep", "read", "h2", "0123456789", "/tmp/keep.txt") // 10 bytes
  await store.markStaleByPath("/tmp/old.txt")
  // Adding a 25-byte block pushes total past the 40-byte cap (10+10+25=45)
  // and must evict the stale "old" block first, not "keep".
  await store.put("new", "read", "h3", "0123456789012345678901234", "/tmp/new.txt")
  const oldContent = await store.get("old")
  const keepContent = await store.get("keep")
  assert.equal(oldContent, undefined, "stale block should have been evicted first")
  assert.equal(keepContent, "0123456789", "non-stale block should survive eviction")
})

test("search finds blocks by tool name and path substring", async () => {
  const root = await freshRoot()
  const store = new ColdStore(root)
  await store.put("g1", "grep", "h1", "match content", "/src/logging.ts")
  await store.put("r1", "read", "h2", "read content", "/src/index.ts")
  const byPath = await store.search("logging")
  assert.equal(byPath.length, 1)
  assert.equal(byPath[0].id, "g1")
  const byTool = await store.search("grep")
  assert.equal(byTool.length, 1)
})

test("estimateTokens is a positive, monotonic-with-length approximation", () => {
  const short = estimateTokens("hi")
  const long = estimateTokens("hi".repeat(1000))
  assert.ok(short > 0)
  assert.ok(long > short)
})

test("hashArgs is stable for identical args and differs for different args", () => {
  const a = hashArgs({ filePath: "/tmp/a.txt" })
  const b = hashArgs({ filePath: "/tmp/a.txt" })
  const c = hashArgs({ filePath: "/tmp/b.txt" })
  assert.equal(a, b)
  assert.notEqual(a, c)
})

test("cached total stays correct after a dangling index entry is dropped", async () => {
  const root = await freshRoot()
  const store = new ColdStore(root)
  await store.put("a", "read", "h1", "0123456789", "/tmp/a.txt") // 10 bytes
  // Simulate disk/index divergence: delete the block file directly,
  // bypassing the store's own API, the way an external process or a
  // partial write could.
  await fs.rm(path.join(root, "blocks", "a.json"))
  const missing = await store.get("a") // triggers the dangling-entry path
  assert.equal(missing, undefined)
  // The regression this guards against: caching the total incrementally
  // means a naive delete-without-decrement would leave totalBytes stuck
  // at 10 forever, even though the block is gone. Confirm it's actually
  // back to 0, not just that get() returned undefined.
  const stats = await store.stats()
  assert.equal(stats.totalBytes, 0)
  assert.equal(stats.blocks, 0)
})
