// ctx-squid — deterministic context-management plugin for opencode.
//
// Scope note (read this before extending): this file implements ONLY what
// is verified working against opencode's documented + confirmed-functional
// plugin hooks as of 2026-07-13. It deliberately does NOT attempt the
// "retroactively rewrite already-sent tool output" mechanism the original
// design sketch assumed, because that path is confirmed broken upstream:
//
//   anomalyco/opencode issue #13574 — tool.execute.after mutations to
//   `output.output` are silently ignored; the UI/context path reads
//   `result.content`, which the hook's type signature does not expose.
//
// See README.md "What this does and doesn't do" for the full breakdown.
// Track that issue; when it's fixed, Layer 2 (threshold pointerization of
// already-executed calls) becomes buildable and should be added here.

import type { Plugin } from "@opencode-ai/plugin"
import { tool } from "@opencode-ai/plugin"
import path from "node:path"
import { ColdStore } from "./lib/store"
import { estimateTokens, hashArgs } from "./lib/estimate"
import { liteCompress, cavemanCompress, isJsonLike, truncateBlock } from "./lib/compress"
import { loadRtkFilters, matchRtkFilter, applyRtkFilter } from "./lib/rtk"

type Config = {
  enabled: boolean
  capBytes: number
  dedupReadTools: string[]
  writeTools: string[]
  tallyLogEnabled: boolean
  // Compression layer (experimental.chat.messages.transform-based).
  compressEnabled: boolean
  // Don't touch history until estimated tokens exceed this fraction of
  // the model's real context.limit — keeps prompt-cache prefixes stable
  // for the common case where a session never gets close to its ceiling.
  compressTriggerRatio: number
  compressRecentTurns: number // always verbatim, most-recent N messages
  compressLiteBandTurns: number // next N messages: lite only, no caveman
  // L2.5: forced compaction, calling client.session.summarize() directly
  // instead of waiting on opencode's native isOverflow() auto-trigger
  // (confirmed unreliable for models lacking limit.input metadata — see
  // [[nvidia-nim-reliability]]). Off by default: real API cost, and it's
  // a manual escape hatch (ctx_compact_now tool), not automatic.
  forcedCompactionEnabled: boolean
  // experimental.session.compacting prompt hardening: append an
  // instruction telling the summarizer to preserve structured/JSON-like
  // state verbatim instead of narrating around it. Directly targets a
  // real observed failure mode (see [[nvidia-nim-reliability]]): a
  // compaction summary once dropped a 42-item unresolved-violations
  // object entirely and inverted a mount-state claim.
  compactionHardeningEnabled: boolean
}

const DEFAULT_CONFIG: Config = {
  enabled: true,
  // Squid cache_dir default: 100 MB, conservative on purpose — raise once
  // real usage data justifies it, per README "Retention policy".
  capBytes: 100 * 1024 * 1024,
  dedupReadTools: ["read", "grep"],
  writeTools: ["write", "edit", "apply_patch"],
  tallyLogEnabled: true,
  compressEnabled: true,
  compressTriggerRatio: 0.5,
  compressRecentTurns: 4,
  compressLiteBandTurns: 12,
  forcedCompactionEnabled: false,
  compactionHardeningEnabled: true,
}

const DEFAULT_CONTEXT_LIMIT = 128_000 // fallback until chat.params observes a real one
const COMPACTION_HARDENING_NOTE =
  "When summarizing, preserve any structured or JSON-like state verbatim " +
  "(counts, IDs, unresolved-item lists, file/mount paths) rather than " +
  "paraphrasing it narratively — a dropped or inverted structured claim " +
  "is a correctness bug, not an acceptable compression loss."

async function loadConfig(directory: string): Promise<Config> {
  try {
    const fs = await import("node:fs/promises")
    const raw = await fs.readFile(path.join(directory, ".opencode", "ctx-squid.jsonc"), "utf8")
    // Strip // line comments before parsing — jsonc, not json.
    const stripped = raw.replace(/^\s*\/\/.*$/gm, "")
    return { ...DEFAULT_CONFIG, ...JSON.parse(stripped) }
  } catch {
    return DEFAULT_CONFIG
  }
}

export const CtxSquid: Plugin = async ({ directory, client }) => {
  const config = await loadConfig(directory)
  const storeRoot = path.join(directory, ".opencode", "ctx-squid-store")
  const store = new ColdStore(storeRoot, config.capBytes)
  const rtkFilters = loadRtkFilters()

  // Per-session tally (Layer 0). Reset per plugin load, which in practice
  // means per opencode process — good enough for the /ctx status tool's
  // "this session so far" reading; durable history lives in cold storage,
  // not in this map.
  const tally = new Map<string, { tokens: number; calls: number }>()
  // Session-scoped: `${sessionID}:${toolName}:${argsHash}` -> block id.
  // Must carry sessionID now — the underlying store is session-scoped
  // (see lib/store.ts), so a global key here would let one session's
  // cache entry get read (and wrongly deleted-on-miss) by another.
  const seenReads = new Map<string, { id: string; path?: string }>()
  // Model context.limit per session, from chat.params (which does carry
  // a real sessionID). experimental.chat.messages.transform itself gets
  // none (confirmed via @opencode-ai/plugin's own type — input: {}), but
  // every message in its own output.messages carries a real, authoritative
  // sessionID on message.info — the same field real UserMessage/
  // AssistantMessage types declare, confirmed via the published SDK types
  // and via how Opencode-DCP (a mature, real, unrelated plugin solving
  // this exact problem) derives its own current session: reading
  // lastUserMessage.info.sessionID off the messages array itself, not
  // relying on any hook-input field. Used below instead of a
  // best-effort/most-recent guess.
  const modelLimitBySession = new Map<string, number>()
  const modelRefBySession = new Map<string, { providerID: string; modelID: string }>()
  const compactionInFlight = new Set<string>()
  // opencode's own internal one-shot agents (title generation, native
  // /compact summarization, session-summary) — real, confirmed names via
  // source: packages/opencode/src/agent/agent.ts defines native hidden
  // agents literally named "title"/"compaction"/"summary", and
  // chat.params's real trigger site (session/llm/request.ts) sets
  // input.agent = input.agent.name directly from that same config. Far
  // more precise than matching system-prompt text for this (the pattern
  // a similar real plugin, Opencode-DCP, uses instead) since this reads
  // an actual identifier opencode itself assigns, not a string that
  // happens to currently appear in a prompt.
  //
  // Compressing what a summarizer/title-generator itself is reading
  // defeats its purpose, so messages.transform skips these sessions
  // entirely below. experimental.session.compacting does NOT get the
  // same skip — that hook exists specifically to act during the
  // compaction agent's own call, skipping it there would defeat it
  // instead.
  const INTERNAL_AGENT_NAMES = new Set(["title", "compaction", "summary"])
  const internalAgentSessions = new Set<string>()

  if (!config.enabled) {
    return {}
  }

  return {
    "chat.params": async (input) => {
      const limit = input.model?.limit?.context
      if (typeof limit === "number" && limit > 0) {
        modelLimitBySession.set(input.sessionID, limit)
      }
      if (input.model?.providerID && input.model?.id) {
        modelRefBySession.set(input.sessionID, { providerID: input.model.providerID, modelID: input.model.id })
      }
      if (INTERNAL_AGENT_NAMES.has(input.agent)) {
        internalAgentSessions.add(input.sessionID)
      }
    },

    "experimental.session.compacting": async (_input, output) => {
      if (!config.compactionHardeningEnabled) return
      output.context = [...(output.context ?? []), COMPACTION_HARDENING_NOTE]
    },

    "experimental.chat.messages.transform": async (_input, output) => {
      if (!config.compressEnabled) return
      const msgs = output.messages
      const total = msgs.length
      if (total <= config.compressRecentTurns) return

      // Real, exact sessionID for this call — every message carries its
      // own on .info.sessionID, so no guessing needed despite the hook
      // itself receiving none.
      const sessionID = msgs[total - 1]?.info.sessionID
      if (sessionID && internalAgentSessions.has(sessionID)) return
      const limit = (sessionID ? modelLimitBySession.get(sessionID) : undefined) ?? DEFAULT_CONTEXT_LIMIT

      let estTokens = 0
      for (const m of msgs) {
        for (const p of m.parts) {
          if (p.type === "text") estTokens += estimateTokens(p.text)
          else if (p.type === "tool" && p.state.status === "completed") {
            estTokens += estimateTokens(p.state.output)
          }
        }
      }
      // Under budget: leave history untouched — keeps prompt-cache
      // prefixes stable, which matters given real usage patterns skew
      // heavily cache-read (see [[opencode-usage]] / usage stats: ~99%
      // of input tokens were cache reads on the DS4 Pro sessions).
      if (estTokens < limit * config.compressTriggerRatio) return

      for (const [idx, m] of msgs.entries()) {
        const distanceFromEnd = total - 1 - idx
        if (distanceFromEnd < config.compressRecentTurns) continue
        const lossy = distanceFromEnd >= config.compressRecentTurns + config.compressLiteBandTurns

        for (const p of m.parts) {
          if (p.type === "text") {
            // No cold-store backup for free-form text — lite only, ever.
            // Zero semantic loss, so safe regardless of recoverability.
            if (!isJsonLike(p.text)) p.text = liteCompress(p.text)
          } else if (p.type === "tool" && p.state.status === "completed") {
            const truncated = truncateBlock(p.state.output)
            if (isJsonLike(truncated)) {
              p.state.output = truncated
              continue
            }
            if (!lossy) {
              p.state.output = liteCompress(truncated)
              continue
            }
            // Lossy caveman rewriting only for tool output ctx-squid can
            // actually recover verbatim — dedupReadTools results are
            // unconditionally cold-stored under `${tool}-${callID}`
            // (see tool.execute.after below), so this id lookup is exact
            // — sessionID here is the real one derived above, not a guess.
            const blockID = `${p.tool}-${p.callID}`
            const recoverable =
              config.dedupReadTools.includes(p.tool) &&
              sessionID !== undefined &&
              (await store.has(sessionID, blockID))
            if (!recoverable) {
              p.state.output = liteCompress(truncated)
              continue
            }
            // RTK first, then caveman on what's left — same stacked
            // composition OmniRoute's own pipeline uses. Applied to the
            // RAW output, not the already-truncated one: RTK's own
            // headLines/tailLines/maxLines does that job, tuned per
            // command family, better than generic truncateBlock for
            // anything RTK recognizes. The shell tool's real input field
            // for the command string is `command` (confirmed via
            // opencode's own tool/shell.ts) — only shell calls carry a
            // real command to match filters against; everything else
            // (and any shell command none of the specific filters
            // recognize) falls through to the generic-output filter,
            // OmniRoute's own catch-all.
            const command = p.tool === "shell" ? String((p.state.input as { command?: unknown }).command ?? "") : ""
            const rtkFilter =
              (command && matchRtkFilter(rtkFilters, command)) ?? rtkFilters.find((f) => f.id === "generic-output")
            const rtkFiltered = rtkFilter ? applyRtkFilter(rtkFilter, p.state.output) : truncated
            p.state.output =
              `${cavemanCompress(rtkFiltered)}\n[compressed by ctx-squid — full output: ctx_recall({id:"${blockID}"})]`
          }
        }
      }
    },

    "tool.execute.before": async (input, output) => {
      const toolName = input.tool
      if (!config.dedupReadTools.includes(toolName)) return

      const argsHash = hashArgs(output.args)
      const key = `${input.sessionID}:${toolName}:${argsHash}`
      const seen = seenReads.get(key)
      if (!seen) return

      // Only short-circuit if the underlying file (when known) hasn't
      // been marked stale since we cached it — a stale entry means the
      // file changed, so re-reading is correct behavior, not waste.
      const previousContent = await store.get(input.sessionID, seen.id)
      if (previousContent === undefined) {
        // Evicted or dropped since — let it re-run normally.
        seenReads.delete(key)
        return
      }

      // Content inlined directly here, not just a pointer to
      // ctx_recall({id:...}) for the model to separately decide to call.
      // The block itself was already mechanical (this throw genuinely
      // prevents re-execution, no model cooperation needed for that
      // part) — but recovery used to require the model choosing to
      // follow up correctly, which is exactly the kind of
      // intent->actual-result gap that shouldn't depend on model
      // discretion. Delivering the content in the same turn also saves
      // the round-trip a separate ctx_recall call would cost.
      throw new Error(
        `ctx-squid: identical ${toolName} call already executed this session (block ${seen.id}). ` +
          `Not re-run — here is the previous result verbatim:\n\n${previousContent}`,
      )
    },

    "tool.execute.after": async (input, output) => {
      if (!config.tallyLogEnabled) return
      const toolName = input.tool
      const content = output.output ?? ""
      const tokens = estimateTokens(content)

      const t = tally.get(input.sessionID) ?? { tokens: 0, calls: 0 }
      t.tokens += tokens
      t.calls += 1
      tally.set(input.sessionID, t)

      // Cold-store every tool's output, universally — not just
      // dedupReadTools — so ctx_recall/ctx_search recoverability never
      // depends on a compaction summary's fidelity. This is the
      // mechanical half of compaction hardening: COMPACTION_HARDENING_NOTE
      // above is a prompt instruction asking the summarizer to preserve
      // structured state, which is real but is still just a request an
      // LLM might not follow — exactly the failure mode a real observed
      // Axiom incident hit (a 42-item violations object dropped from a
      // summary). Storing the raw output here means recoverability
      // doesn't depend on that instruction being followed at all: the
      // data is already safe, on disk, regardless of what the summary
      // says. Excludes ctx-squid's own tools — storing "the result of a
      // recall" isn't work product worth keeping.
      const OWN_TOOLS = new Set(["ctx_recall", "ctx_search", "ctx_status", "ctx_compact_now"])
      if (!OWN_TOOLS.has(toolName)) {
        const argsHash = hashArgs((input as { args?: unknown }).args)
        const id = `${toolName}-${input.callID}`
        const filePath =
          typeof (input as { args?: { filePath?: string } }).args?.filePath === "string"
            ? (input as { args: { filePath: string } }).args.filePath
            : undefined
        await store.put(input.sessionID, id, toolName, argsHash, content, filePath)
        // Dedup-blocking itself stays scoped to dedupReadTools only,
        // deliberately conservative (see README) — re-running e.g. a
        // shell command is not generally safe to skip on identical
        // arguments alone. Only read/grep-family calls get their
        // seenReads entry, which is what tool.execute.before actually
        // checks to decide whether to block a re-run.
        if (config.dedupReadTools.includes(toolName)) {
          seenReads.set(`${input.sessionID}:${toolName}:${argsHash}`, { id, path: filePath })
        }
      }

      // Supersede-writes / staleness tagging (Layer 1.5, MESI-derived):
      // a write/edit completing against a path invalidates any cold block
      // recorded against that same path, scoped to this session's own
      // pointer table (another session's identical path/content is its
      // own business, not this session's to invalidate).
      if (config.writeTools.includes(toolName)) {
        const filePath = (input as { args?: { filePath?: string } }).args?.filePath
        if (typeof filePath === "string") {
          const staled = await store.markStaleByPath(input.sessionID, filePath)
          if (staled.length) {
            await client.app.log({
              body: {
                service: "ctx-squid",
                level: "info",
                message: `marked ${staled.length} cold block(s) stale after write`,
                extra: { filePath, blocks: staled },
              },
            })
          }
        }
      }
    },

    tool: {
      ctx_recall: tool({
        description:
          "Fetch the full, verbatim content of a previously executed tool call by its " +
          "ctx-squid block ID. Use this instead of re-running a read/grep call that " +
          "ctx-squid has already flagged as a duplicate.",
        args: {
          id: tool.schema.string(),
        },
        async execute(args, context) {
          if (!context.sessionID) return "ctx-squid: no sessionID in tool context."
          const content = await store.get(context.sessionID, args.id)
          if (content === undefined) {
            return `ctx-squid: no block found for id "${args.id}" (evicted, never existed, belongs to a different session, or the store was cleared).`
          }
          return content
        },
      }),

      ctx_search: tool({
        description:
          "Search ctx-squid's cold store for prior tool results by tool name or file path " +
          "substring, scoped to this session's own history. Returns candidate block IDs to " +
          "pass to ctx_recall — this is a plain keyword lookup over an inverted index, not " +
          "semantic search.",
        args: {
          query: tool.schema.string(),
        },
        async execute(args, context) {
          if (!context.sessionID) return "ctx-squid: no sessionID in tool context."
          const results = await store.search(context.sessionID, args.query)
          if (results.length === 0) return `ctx-squid: no matches for "${args.query}".`
          return results
            .slice(0, 20)
            .map((m) => `${m.id}  tool=${m.tool}  path=${m.path ?? "(n/a)"}  stale=${m.stale}`)
            .join("\n")
        },
      }),

      ctx_compact_now: tool({
        description:
          "Force session compaction immediately via opencode's own summarizer, instead of " +
          "waiting for its native auto-trigger (which is unreliable for models missing " +
          "limit.input metadata). Costs a real API call. Disabled unless " +
          "forcedCompactionEnabled is set in ctx-squid.jsonc.",
        args: {},
        async execute(_args, context) {
          if (!config.forcedCompactionEnabled) {
            return "ctx-squid: forcedCompactionEnabled is false in ctx-squid.jsonc — ctx_compact_now is disabled."
          }
          const sessionID = context.sessionID
          if (!sessionID) return "ctx-squid: no sessionID in tool context."
          if (compactionInFlight.has(sessionID)) {
            return "ctx-squid: a forced compaction is already in flight for this session."
          }
          compactionInFlight.add(sessionID)
          try {
            const ref = modelRefBySession.get(sessionID)
            await client.session.summarize({
              path: { id: sessionID },
              ...(ref ? { body: { providerID: ref.providerID, modelID: ref.modelID } } : {}),
            })
            return "ctx-squid: forced compaction requested."
          } finally {
            compactionInFlight.delete(sessionID)
          }
        },
      }),

      ctx_status: tool({
        description:
          "Report ctx-squid's current cold-store size, block count, and this session's " +
          "tallied tool-output token estimate. Use to check whether ctx-squid is active " +
          "and what state it's tracking.",
        args: {},
        async execute(_args, context) {
          const sessionID = context.sessionID ?? ""
          const stats = await store.stats(sessionID)
          const sessionTally = tally.get(sessionID) ?? { tokens: 0, calls: 0 }
          return [
            `ctx-squid status`,
            `  physical cold store (shared across sessions): ${stats.physicalBlocks} blocks, ` +
              `${(stats.totalBytes / 1024 / 1024).toFixed(2)} MB / ${(stats.capBytes / 1024 / 1024).toFixed(0)} MB cap`,
            `  this session's own pointers: ${stats.sessionPointers} (${stats.staleSessionPointers} stale)`,
            `  this session: ${sessionTally.calls} tool calls, ~${sessionTally.tokens} tokens tallied`,
            ``,
            `Known limitation: ctx-squid does not remove already-executed tool output from`,
            `the live conversation (blocked upstream by anomalyco/opencode#13574). It`,
            `prevents duplicate re-execution and gives you ctx_recall/ctx_search as an`,
            `on-demand alternative, but native /compact still governs what's actually sent`,
            `to the model. See README.md for details.`,
          ].join("\n")
        },
      }),
    },
  }
}

export default CtxSquid
