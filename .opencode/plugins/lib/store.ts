// Cold storage for ctx-squid.
//
// Design: Squid's cache_dir model — a size-capped directory of independently
// keyed objects, evicted LRU by default when the cap is hit. See README.md
// "Retention policy" for the full rationale.
//
// Deliberately dependency-free: flat JSON files on disk, no SQLite driver,
// no external package. One file per block under <root>/blocks/<id>.json,
// plus a single index.json tracking metadata (size, lastRecalledAt,
// stale) so eviction decisions never require reading every block.

import { promises as fs } from "node:fs"
import path from "node:path"

export type BlockMeta = {
  id: string
  tool: string
  argsHash: string
  path?: string
  createdAt: number
  lastRecalledAt: number
  bytes: number
  stale: boolean
}

export type Index = Record<string, BlockMeta>

const INDEX_FILE = "index.json"
const BLOCKS_DIR = "blocks"

export class ColdStore {
  private readonly root: string
  private readonly capBytes: number
  private index: Index = {}
  private loaded = false
  // Cached running total, maintained incrementally rather than recomputed
  // via a full reduce on every put/evict — O(1) per update instead of
  // O(n) per call, matters once the store holds more than a handful of
  // blocks.
  private cachedTotalBytes = 0

  constructor(root: string, capBytes = 100 * 1024 * 1024 /* Squid cache_dir default: 100 MB */) {
    this.root = root
    this.capBytes = capBytes
  }

  private async ensureLoaded() {
    if (this.loaded) return
    await fs.mkdir(path.join(this.root, BLOCKS_DIR), { recursive: true })
    try {
      const raw = await fs.readFile(path.join(this.root, INDEX_FILE), "utf8")
      this.index = JSON.parse(raw)
    } catch {
      this.index = {}
    }
    // One unavoidable O(n) pass at load time to seed the running total;
    // every put/evict after this stays O(1) by adjusting it incrementally
    // instead of re-summing the whole index each time.
    this.cachedTotalBytes = Object.values(this.index).reduce((sum, m) => sum + m.bytes, 0)
    this.loaded = true
  }

  private async persistIndex() {
    await fs.writeFile(path.join(this.root, INDEX_FILE), JSON.stringify(this.index), "utf8")
  }

  private blockFile(id: string) {
    return path.join(this.root, BLOCKS_DIR, `${id}.json`)
  }

  // Evict least-recently-recalled blocks until under cap.
  // Stale blocks are always evicted first, regardless of recency —
  // a stale block is known-wrong, not just old.
  private async evictToFit(incomingBytes: number) {
    let total = this.cachedTotalBytes + incomingBytes
    if (total <= this.capBytes) return

    const entries = Object.values(this.index).sort((a, b) => {
      if (a.stale !== b.stale) return a.stale ? -1 : 1 // stale first
      return a.lastRecalledAt - b.lastRecalledAt // then oldest-recalled first
    })

    for (const entry of entries) {
      if (total <= this.capBytes) break
      await fs.rm(this.blockFile(entry.id), { force: true })
      total -= entry.bytes
      this.cachedTotalBytes -= entry.bytes
      delete this.index[entry.id]
    }
    await this.persistIndex()
  }

  async put(id: string, tool: string, argsHash: string, content: string, filePath?: string): Promise<void> {
    await this.ensureLoaded()
    const bytes = Buffer.byteLength(content, "utf8")
    await this.evictToFit(bytes)
    // Write-ahead: content lands on disk before the index (and therefore
    // the hot-context placeholder swap the caller performs) is considered
    // committed. If the process dies between these two writes, the next
    // load simply won't know about this block — safe failure, not a
    // dangling pointer to nothing.
    await fs.writeFile(this.blockFile(id), content, "utf8")
    this.index[id] = {
      id,
      tool,
      argsHash,
      path: filePath,
      createdAt: Date.now(),
      lastRecalledAt: Date.now(),
      bytes,
      stale: false,
    }
    this.cachedTotalBytes += bytes
    await this.persistIndex()
  }

  // Existence check only — unlike get(), does not touch lastRecalledAt or
  // read the block file. Used by callers that need to know "is this
  // recoverable via ctx_recall" without counting as a recall themselves
  // (e.g. the compression layer deciding whether lossy rewriting of a
  // live copy is safe because a verbatim cold copy still exists).
  async has(id: string): Promise<boolean> {
    await this.ensureLoaded()
    return id in this.index
  }

  async get(id: string): Promise<string | undefined> {
    await this.ensureLoaded()
    const meta = this.index[id]
    if (!meta) return undefined
    try {
      const content = await fs.readFile(this.blockFile(id), "utf8")
      meta.lastRecalledAt = Date.now()
      await this.persistIndex()
      return content
    } catch {
      // Index says it exists, disk disagrees — drop the dangling entry.
      // Must decrement the cached total here too, or it silently drifts
      // out of sync with reality every time this path fires.
      this.cachedTotalBytes -= meta.bytes
      delete this.index[id]
      await this.persistIndex()
      return undefined
    }
  }

  // Mechanical staleness tagging (MESI-derived): call this whenever a
  // write/edit tool completes against `filePath`. Any cold block recorded
  // against that same path is flagged stale, not silently left recallable.
  async markStaleByPath(filePath: string): Promise<string[]> {
    await this.ensureLoaded()
    const affected: string[] = []
    for (const meta of Object.values(this.index)) {
      if (meta.path === filePath && !meta.stale) {
        meta.stale = true
        affected.push(meta.id)
      }
    }
    if (affected.length) await this.persistIndex()
    return affected
  }

  // Inverted index over tool name + path, for recall(query=...).
  // Deliberately not semantic/embedding-based — see README "What this
  // does not do" for why that's an explicit, acknowledged limitation.
  async search(query: string): Promise<BlockMeta[]> {
    await this.ensureLoaded()
    const q = query.toLowerCase()
    return Object.values(this.index)
      .filter((m) => m.tool.toLowerCase().includes(q) || (m.path ?? "").toLowerCase().includes(q))
      .sort((a, b) => b.lastRecalledAt - a.lastRecalledAt)
  }

  async stats() {
    await this.ensureLoaded()
    const values = Object.values(this.index)
    return {
      blocks: values.length,
      totalBytes: this.cachedTotalBytes,
      capBytes: this.capBytes,
      staleBlocks: values.filter((m) => m.stale).length,
    }
  }
}
