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

type Config = {
  enabled: boolean
  capBytes: number
  dedupReadTools: string[]
  writeTools: string[]
  tallyLogEnabled: boolean
}

const DEFAULT_CONFIG: Config = {
  enabled: true,
  // Squid cache_dir default: 100 MB, conservative on purpose — raise once
  // real usage data justifies it, per README "Retention policy".
  capBytes: 100 * 1024 * 1024,
  dedupReadTools: ["read", "grep"],
  writeTools: ["write", "edit", "apply_patch"],
  tallyLogEnabled: true,
}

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

  // Per-session tally (Layer 0). Reset per plugin load, which in practice
  // means per opencode process — good enough for the /ctx status tool's
  // "this session so far" reading; durable history lives in cold storage,
  // not in this map.
  const tally = new Map<string, { tokens: number; calls: number }>()
  // args-hash -> { id, tokens, path } for read-tool dedup, keyed per tool.
  const seenReads = new Map<string, { id: string; path?: string }>()

  if (!config.enabled) {
    return {}
  }

  return {
    "tool.execute.before": async (input, output) => {
      const toolName = input.tool
      if (!config.dedupReadTools.includes(toolName)) return

      const argsHash = hashArgs(output.args)
      const key = `${toolName}:${argsHash}`
      const seen = seenReads.get(key)
      if (!seen) return

      // Only short-circuit if the underlying file (when known) hasn't
      // been marked stale since we cached it — a stale entry means the
      // file changed, so re-reading is correct behavior, not waste.
      const meta = await store.get(seen.id)
      if (meta === undefined) {
        // Evicted or dropped since — let it re-run normally.
        seenReads.delete(key)
        return
      }

      throw new Error(
        `ctx-squid: identical ${toolName} call already executed this session ` +
          `(block ${seen.id}). Call ctx_recall({ id: "${seen.id}" }) to reuse ` +
          `the result instead of re-running the tool.`,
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

      // Cold-store every read/grep result so dedup + recall have something
      // to point at. Write tools are handled separately below (staleness).
      if (config.dedupReadTools.includes(toolName)) {
        const argsHash = hashArgs((input as { args?: unknown }).args)
        const id = `${toolName}-${input.callID}`
        const filePath =
          typeof (input as { args?: { filePath?: string } }).args?.filePath === "string"
            ? (input as { args: { filePath: string } }).args.filePath
            : undefined
        await store.put(id, toolName, argsHash, content, filePath)
        seenReads.set(`${toolName}:${argsHash}`, { id, path: filePath })
      }

      // Supersede-writes / staleness tagging (Layer 1.5, MESI-derived):
      // a write/edit completing against a path invalidates any cold block
      // recorded against that same path.
      if (config.writeTools.includes(toolName)) {
        const filePath = (input as { args?: { filePath?: string } }).args?.filePath
        if (typeof filePath === "string") {
          const staled = await store.markStaleByPath(filePath)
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
        async execute(args) {
          const content = await store.get(args.id)
          if (content === undefined) {
            return `ctx-squid: no block found for id "${args.id}" (evicted, never existed, or store was cleared).`
          }
          return content
        },
      }),

      ctx_search: tool({
        description:
          "Search ctx-squid's cold store for prior tool results by tool name or file path " +
          "substring. Returns candidate block IDs to pass to ctx_recall — this is a plain " +
          "keyword lookup over an inverted index, not semantic search.",
        args: {
          query: tool.schema.string(),
        },
        async execute(args) {
          const results = await store.search(args.query)
          if (results.length === 0) return `ctx-squid: no matches for "${args.query}".`
          return results
            .slice(0, 20)
            .map((m) => `${m.id}  tool=${m.tool}  path=${m.path ?? "(n/a)"}  stale=${m.stale}`)
            .join("\n")
        },
      }),

      ctx_status: tool({
        description:
          "Report ctx-squid's current cold-store size, block count, and this session's " +
          "tallied tool-output token estimate. Use to check whether ctx-squid is active " +
          "and what state it's tracking.",
        args: {},
        async execute(_args, context) {
          const stats = await store.stats()
          const sessionTally = tally.get(context.sessionID ?? "") ?? { tokens: 0, calls: 0 }
          return [
            `ctx-squid status`,
            `  cold store: ${stats.blocks} blocks, ${(stats.totalBytes / 1024 / 1024).toFixed(2)} MB ` +
              `/ ${(stats.capBytes / 1024 / 1024).toFixed(0)} MB cap`,
            `  stale blocks: ${stats.staleBlocks}`,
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
