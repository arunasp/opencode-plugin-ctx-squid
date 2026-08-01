// Cold storage for ctx-squid — two-tier, content-addressed.
//
// Physical layer: content-addressed (sha256), refcounted, shared across
// every session on this server — two sessions reading the same file
// store it once, not twice.
//
// Logical layer: per-session pointer tables. A session's dedup-check and
// its ctx_recall/ctx_search visibility can only ever consult its OWN
// pointers, never another session's — even when both point at identical
// physical bytes. Real gap found running behind a shared multi-session
// server (opencode-model-eval's pattern: one server, one directory, many
// sequential/concurrent sessions) — the original single-tier/single-index
// design implicitly assumed one user, one session, never stated as an
// assumption until that came up.
//
// Both tiers survive session end and opencode's own /compact independent
// of any special handling: this is disk state, not conversation state.
// Compaction only ever touches message history; nothing here is IN that
// history. A brand-new session's pointer table starts empty (correct —
// it never made those calls itself) but benefits from the physical
// dedup the moment it reads something another session already cold-stored.
// After compaction wipes any explicit "call ctx_recall({id:...})" text
// from context, ctx_search remains the rediscovery path — it's scoped to
// the calling session's own pointer table, which compaction never touches.
//
// Note on staleness: it moved from a physical-block property to a
// pointer property, deliberately, not by oversight. The same physical
// bytes could be valid for one session's path record and stale for
// another's — staleness is a session's opinion about a path, not a fact
// about content. Physical eviction is therefore pure LRU with an
// orphan-first preference (refCount === 0 evicts before anything still
// referenced), not stale-first the way the single-tier version was.

import { promises as fs } from "node:fs"
import path from "node:path"
import os from "node:os"
import { createHash } from "node:crypto"

export type PointerMeta = {
  id: string
  tool: string
  argsHash: string
  path?: string
  contentHash: string
  createdAt: number
  lastRecalledAt: number
  stale: boolean
}

export type ContentMeta = {
  contentHash: string
  bytes: number
  createdAt: number
  lastAccessedAt: number
  refCount: number
}

export type MemoryScope = "global" | "project"

export type MemoryBlock = {
  scope: MemoryScope
  label: string
  description: string
  limit: number
  readOnly: boolean
  value: string
  lastModified: number
}

type SessionIndex = Record<string, PointerMeta>
type ContentIndex = Record<string, ContentMeta>

const CONTENT_INDEX_FILE = "content-index.json"
const CONTENT_DIR = "content"
const SESSIONS_DIR = "sessions"
const SESSION_INDEX_FILE = "index.json"
const MEMORY_DIR = "memory"
const DEFAULT_MEMORY_BLOCK_LIMIT = 5000 // chars, matches opencode-agent-memory's own default

function hashContent(content: string): string {
  // sha256, not the FNV-1a used for argsHash elsewhere — content-addressed
  // storage defines data identity, so it needs real collision resistance,
  // not just a cheap cache key. node:crypto is a Node/Bun built-in, not an
  // external dependency, so this stays within the project's zero-dep rule.
  return createHash("sha256").update(content, "utf8").digest("hex")
}

export class ColdStore {
  private readonly root: string
  private readonly capBytes: number
  private readonly globalMemoryRoot: string
  private contentIndex: ContentIndex = {}
  private contentLoaded = false
  private cachedTotalBytes = 0
  private readonly sessionIndexes = new Map<string, SessionIndex>()

  constructor(
    root: string,
    capBytes = 100 * 1024 * 1024 /* Squid cache_dir default: 100 MB */,
    globalMemoryRoot = path.join(os.homedir(), ".config", "opencode", "ctx-squid-memory"),
  ) {
    this.root = root
    this.capBytes = capBytes
    this.globalMemoryRoot = globalMemoryRoot
  }

  // ---- physical layer ----

  private async ensureContentLoaded() {
    if (this.contentLoaded) return
    await fs.mkdir(path.join(this.root, CONTENT_DIR), { recursive: true })
    try {
      const raw = await fs.readFile(path.join(this.root, CONTENT_INDEX_FILE), "utf8")
      this.contentIndex = JSON.parse(raw)
    } catch {
      this.contentIndex = {}
    }
    this.cachedTotalBytes = Object.values(this.contentIndex).reduce((sum, m) => sum + m.bytes, 0)
    this.contentLoaded = true
  }

  private async persistContentIndex() {
    await fs.writeFile(path.join(this.root, CONTENT_INDEX_FILE), JSON.stringify(this.contentIndex), "utf8")
  }

  private contentFile(hash: string) {
    return path.join(this.root, CONTENT_DIR, `${hash}.json`)
  }

  private releaseContentRef(contentHash: string) {
    const meta = this.contentIndex[contentHash]
    if (!meta) return
    meta.refCount = Math.max(0, meta.refCount - 1)
  }

  // Evict physical content LRU by lastAccessedAt until under cap, orphans
  // (refCount === 0) first. Evicting content something still points to is
  // safe by design, not just tolerated: get() on the orphaned session
  // pointer detects the missing physical file and drops its own dangling
  // entry gracefully — same lazy-cleanup pattern the single-tier store
  // always used, just one layer down now.
  private async evictToFit(incomingBytes: number) {
    let total = this.cachedTotalBytes + incomingBytes
    if (total <= this.capBytes) return

    const entries = Object.values(this.contentIndex).sort((a, b) => {
      const aOrphan = a.refCount === 0
      const bOrphan = b.refCount === 0
      if (aOrphan !== bOrphan) return aOrphan ? -1 : 1
      return a.lastAccessedAt - b.lastAccessedAt
    })

    for (const entry of entries) {
      if (total <= this.capBytes) break
      await fs.rm(this.contentFile(entry.contentHash), { force: true })
      total -= entry.bytes
      this.cachedTotalBytes -= entry.bytes
      delete this.contentIndex[entry.contentHash]
    }
    await this.persistContentIndex()
  }

  // ---- session layer ----

  private async ensureSessionLoaded(sessionID: string): Promise<SessionIndex> {
    const cached = this.sessionIndexes.get(sessionID)
    if (cached) return cached
    const dir = path.join(this.root, SESSIONS_DIR, sessionID)
    await fs.mkdir(dir, { recursive: true })
    let index: SessionIndex = {}
    try {
      const raw = await fs.readFile(path.join(dir, SESSION_INDEX_FILE), "utf8")
      index = JSON.parse(raw)
    } catch {
      index = {}
    }
    this.sessionIndexes.set(sessionID, index)
    return index
  }

  private async persistSessionIndex(sessionID: string, index: SessionIndex) {
    const dir = path.join(this.root, SESSIONS_DIR, sessionID)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, SESSION_INDEX_FILE), JSON.stringify(index), "utf8")
  }

  // ---- public API — every call is scoped to a specific session ----

  async put(
    sessionID: string,
    id: string,
    tool: string,
    argsHash: string,
    content: string,
    filePath?: string,
  ): Promise<void> {
    await this.ensureContentLoaded()
    const index = await this.ensureSessionLoaded(sessionID)
    const contentHash = hashContent(content)
    const bytes = Buffer.byteLength(content, "utf8")
    const existingPointer = index[id]

    // Re-put of the same pointer id pointing at DIFFERENT content: release
    // the old physical reference first, or refCount leaks — this is the
    // exact bug class ("re-put-same-id leaked bytes") already found and
    // fixed once in the single-tier version; re-introducible in a new
    // shape here if not handled explicitly.
    if (existingPointer && existingPointer.contentHash !== contentHash) {
      this.releaseContentRef(existingPointer.contentHash)
    }

    if (!this.contentIndex[contentHash]) {
      await this.evictToFit(bytes)
      await fs.writeFile(this.contentFile(contentHash), content, "utf8")
      this.contentIndex[contentHash] = {
        contentHash,
        bytes,
        createdAt: Date.now(),
        lastAccessedAt: Date.now(),
        refCount: 0,
      }
      this.cachedTotalBytes += bytes
    }

    // Only bump refCount if this session didn't already hold this exact
    // pointer -> content link (a no-op re-put must not double-count).
    if (!existingPointer || existingPointer.contentHash !== contentHash) {
      this.contentIndex[contentHash].refCount += 1
    }
    this.contentIndex[contentHash].lastAccessedAt = Date.now()
    await this.persistContentIndex()

    index[id] = {
      id,
      tool,
      argsHash,
      path: filePath,
      contentHash,
      createdAt: existingPointer?.createdAt ?? Date.now(),
      lastRecalledAt: Date.now(),
      stale: false,
    }
    await this.persistSessionIndex(sessionID, index)
  }

  // Existence check within the CALLING session's own pointer table only.
  // Does not touch lastRecalledAt or read the physical file.
  async has(sessionID: string, id: string): Promise<boolean> {
    const index = await this.ensureSessionLoaded(sessionID)
    return id in index
  }

  async get(sessionID: string, id: string): Promise<string | undefined> {
    await this.ensureContentLoaded()
    const index = await this.ensureSessionLoaded(sessionID)
    const pointer = index[id]
    if (!pointer) return undefined

    const contentMeta = this.contentIndex[pointer.contentHash]
    if (!contentMeta) {
      // Physical content was evicted out from under this pointer.
      delete index[id]
      await this.persistSessionIndex(sessionID, index)
      return undefined
    }

    try {
      const content = await fs.readFile(this.contentFile(pointer.contentHash), "utf8")
      pointer.lastRecalledAt = Date.now()
      contentMeta.lastAccessedAt = Date.now()
      await this.persistSessionIndex(sessionID, index)
      await this.persistContentIndex()
      return content
    } catch {
      // Index says the physical file exists, disk disagrees — drop both
      // the physical entry and this session's dangling pointer.
      delete this.contentIndex[pointer.contentHash]
      this.cachedTotalBytes -= contentMeta.bytes
      await this.persistContentIndex()
      delete index[id]
      await this.persistSessionIndex(sessionID, index)
      return undefined
    }
  }

  // Mechanical staleness tagging (MESI-derived), scoped to the calling
  // session's own path records — see the file header for why this moved
  // off the physical layer.
  async markStaleByPath(sessionID: string, filePath: string): Promise<string[]> {
    const index = await this.ensureSessionLoaded(sessionID)
    const affected: string[] = []
    for (const pointer of Object.values(index)) {
      if (pointer.path === filePath && !pointer.stale) {
        pointer.stale = true
        affected.push(pointer.id)
      }
    }
    if (affected.length) await this.persistSessionIndex(sessionID, index)
    return affected
  }

  // Inverted index over tool name + path, scoped to the calling session's
  // own pointers only — never another session's, even post-compaction.
  async search(sessionID: string, query: string): Promise<PointerMeta[]> {
    const index = await this.ensureSessionLoaded(sessionID)
    const q = query.toLowerCase()
    return Object.values(index)
      .filter((m) => m.tool.toLowerCase().includes(q) || (m.path ?? "").toLowerCase().includes(q))
      .sort((a, b) => b.lastRecalledAt - a.lastRecalledAt)
  }

  async stats(sessionID: string) {
    await this.ensureContentLoaded()
    const index = await this.ensureSessionLoaded(sessionID)
    const pointers = Object.values(index)
    return {
      physicalBlocks: Object.keys(this.contentIndex).length,
      totalBytes: this.cachedTotalBytes,
      capBytes: this.capBytes,
      sessionPointers: pointers.length,
      staleSessionPointers: pointers.filter((p) => p.stale).length,
    }
  }

  // ---- memory-block layer — label-keyed, not content-addressed; not
  // session-scoped, deliberately (the whole point is visibility across
  // every session and surviving compaction). A genuinely separate
  // storage concern from the two tiers above, kept in this same class
  // per the original design direction ("same ColdStore pattern... not a
  // new subsystem"), not a content-hash/refcount concern at all.
  //
  // Two real scopes: "global" (~/.config/opencode/ctx-squid-memory/,
  // independent of this store's own project-scoped root — survives
  // switching projects entirely, e.g. Axiom-configuration-style
  // instructions that apply everywhere) and "project" (<root>/memory/,
  // this project only).
  //
  // Size cap and the readOnly flag are both enforced mechanically here,
  // not left as something a plugin author has to remember to check
  // before calling setMemoryBlock — a write that would exceed limit, or
  // that targets a pinned block, fails outright rather than silently
  // succeeding. This is the actual point of building this layer at all:
  // a limit or a pin that's only a comment or a convention is exactly
  // the enforcement-only-on-paper failure mode this whole design step
  // exists to avoid.

  private memoryDir(scope: MemoryScope): string {
    return scope === "global" ? this.globalMemoryRoot : path.join(this.root, MEMORY_DIR)
  }

  private memoryFile(scope: MemoryScope, label: string): string {
    return path.join(this.memoryDir(scope), `${validateMemoryLabel(label)}.json`)
  }

  async getMemoryBlock(scope: MemoryScope, label: string): Promise<MemoryBlock | undefined> {
    const filePath = this.memoryFile(scope, label)
    try {
      const [raw, stat] = await Promise.all([fs.readFile(filePath, "utf8"), fs.stat(filePath)])
      const parsed = JSON.parse(raw) as Omit<MemoryBlock, "lastModified">
      return { ...parsed, lastModified: stat.mtimeMs }
    } catch {
      return undefined
    }
  }

  async listMemoryBlocks(scope: MemoryScope | "all"): Promise<MemoryBlock[]> {
    const scopes: MemoryScope[] = scope === "all" ? ["global", "project"] : [scope]
    const blocks: MemoryBlock[] = []
    for (const s of scopes) {
      const dir = this.memoryDir(s)
      let entries: string[]
      try {
        entries = await fs.readdir(dir)
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue
        const block = await this.getMemoryBlock(s, entry.slice(0, -".json".length))
        if (block) blocks.push(block)
      }
    }
    // Deterministic ordering for prompt-cache friendliness when this is
    // eventually swept into context — global before project, then
    // alphabetical by label. Same reasoning opencode-agent-memory's own
    // stableSortBlocks documents: unstable ordering means a rebuilt
    // prompt prefix diverges from the previous one for no content
    // reason, which costs a cache hit for nothing.
    blocks.sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === "global" ? -1 : 1
      return a.label.localeCompare(b.label)
    })
    return blocks
  }

  async setMemoryBlock(
    scope: MemoryScope,
    label: string,
    value: string,
    opts?: { description?: string; limit?: number; readOnly?: boolean },
  ): Promise<void> {
    const safeLabel = validateMemoryLabel(label)
    const existing = await this.getMemoryBlock(scope, safeLabel)

    // Pinning enforced here, mechanically — not a convention the caller
    // has to remember to respect. A pinned block cannot be overwritten
    // by this call at all, full stop, regardless of who's calling it or
    // why.
    if (existing?.readOnly) {
      throw new Error(`ctx-squid: memory block ${scope}:${safeLabel} is read-only (pinned) — cannot overwrite.`)
    }

    const limit = opts?.limit ?? existing?.limit ?? DEFAULT_MEMORY_BLOCK_LIMIT
    if (value.length > limit) {
      throw new Error(
        `ctx-squid: memory block ${scope}:${safeLabel} exceeds its limit ` +
          `(${value.length} chars > ${limit} limit) — write refused, not truncated silently.`,
      )
    }

    const dir = this.memoryDir(scope)
    await fs.mkdir(dir, { recursive: true })
    const block: Omit<MemoryBlock, "lastModified"> = {
      scope,
      label: safeLabel,
      description: opts?.description ?? existing?.description ?? "",
      limit,
      readOnly: opts?.readOnly ?? existing?.readOnly ?? false,
      value,
    }
    await fs.writeFile(this.memoryFile(scope, safeLabel), JSON.stringify(block), "utf8")
  }

  // Targeted find/replace within a block instead of a full overwrite —
  // cheaper for a model to express a small edit, and still goes through
  // the same pin + limit enforcement as setMemoryBlock (delegates to it,
  // doesn't duplicate the checks).
  async replaceInMemoryBlock(scope: MemoryScope, label: string, oldText: string, newText: string): Promise<void> {
    const block = await this.getMemoryBlock(scope, label)
    if (!block) throw new Error(`ctx-squid: memory block ${scope}:${label} not found.`)
    if (!block.value.includes(oldText)) {
      throw new Error(`ctx-squid: text not found in memory block ${scope}:${label}.`)
    }
    await this.setMemoryBlock(scope, label, block.value.replace(oldText, newText))
  }
}

function validateMemoryLabel(label: string): string {
  const trimmed = label.trim()
  if (!/^[a-z0-9][a-z0-9-_]{1,60}$/i.test(trimmed)) {
    throw new Error(`ctx-squid: invalid memory block label "${label}" — letters/numbers/dash/underscore, 2-61 chars.`)
  }
  return trimmed
}
