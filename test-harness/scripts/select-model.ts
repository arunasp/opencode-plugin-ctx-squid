#!/usr/bin/env node
// select-model.ts — provider/model discovery for the test harness.
//
// A faithful TypeScript port of arunasp/opencode-model-eval's
// scripts/discover_and_select_model.py — same parsing, same free-tier
// heuristic, same auto-select size heuristic, same three modes. Ported
// rather than copied wholesale because this harness is TS-only by its
// own established convention (see CODEGEN.md — Python/MQL5 sections were
// deliberately pruned from this project once as scope creep). Logic is
// unchanged; only the language and CLI-parsing surface are native here.
//
// Modes:
//   --model provider/id   Skip discovery, select this exact model.
//   --list-json           Print every free/non-excluded candidate as
//                          JSON, no selection, no file written.
//   (neither)              Auto-select via the same size heuristic.
//
// Uses `opencode models --verbose`, per opencode-model-eval's own
// confirmed source read (packages/opencode/src/cli/cmd/models.ts):
// prints, per model, `<providerID>/<modelID>` then a JSON metadata block
// (optionally spanning multiple lines). Free-tier heuristic (cost field
// absent, or all cost sub-values zero) is inferred from the same
// confirmed schema opencode-model-eval used
// (packages/core/src/models-dev.ts: cost is optional) — not independently
// re-verified against live provider output in this port; if selection
// looks wrong, run `opencode models --verbose` directly first.

import { execFileSync } from "node:child_process"
import { writeFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

export type ModelRecord = {
  provider: string
  model: string
  fullId: string
  meta: Record<string, unknown>
}

export function runOpencodeModelsVerbose(): string {
  try {
    return execFileSync("opencode", ["models", "--verbose"], {
      encoding: "utf8",
      timeout: 30_000,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`ERROR: 'opencode models --verbose' failed: ${message}`)
    process.exit(1)
  }
}

// Parses the `providerID/modelID\n{json}\n` stream into records. Tolerant
// of the JSON block spanning multiple lines (pretty-printed) — same
// brace-depth tracking approach as the Python original.
export function parseModels(raw: string): ModelRecord[] {
  const lines = raw.split("\n")
  const records: ModelRecord[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    if (line.includes("/") && !line.startsWith("{")) {
      const providerModel = line
      i += 1
      const jsonLines: string[] = []
      let depth = 0
      let started = false
      while (i < lines.length) {
        jsonLines.push(lines[i])
        depth += (lines[i].match(/{/g) ?? []).length - (lines[i].match(/}/g) ?? []).length
        if (lines[i].includes("{")) started = true
        i += 1
        if (started && depth <= 0) break
      }
      let meta: Record<string, unknown> = {}
      try {
        meta = jsonLines.length ? JSON.parse(jsonLines.join("\n")) : {}
      } catch {
        meta = {}
      }
      const slash = providerModel.indexOf("/")
      records.push({
        provider: providerModel.slice(0, slash),
        model: providerModel.slice(slash + 1),
        fullId: providerModel,
        meta,
      })
    } else {
      i += 1
    }
  }
  return records
}

export function isFree(record: ModelRecord): boolean {
  const cost = record.meta?.["cost"]
  if (cost === undefined || cost === null) return true
  if (typeof cost === "object") {
    return Object.values(cost as Record<string, unknown>).every((v) => typeof v !== "number" || v === 0)
  }
  return false
}

export function freeCandidates(records: ModelRecord[], excludeIds: Set<string>): ModelRecord[] {
  return records.filter((r) => isFree(r) && !excludeIds.has(r.fullId))
}

// opencode-routed entries excluded here specifically — they've included
// known-broken candidates before (see project memory: hy3 confirmed
// non-functional). An unattended auto-pick shouldn't risk landing on
// one; --list-json deliberately does NOT apply this exclusion, same as
// the Python original — a human looking at the output can decide.
export function autoSelect(records: ModelRecord[], excludeIds: Set<string>): ModelRecord | undefined {
  const candidates = freeCandidates(records, excludeIds).filter((r) => r.provider !== "opencode")
  if (candidates.length === 0) return undefined

  const sizeHint = (r: ModelRecord): number => {
    const mid = r.model.toLowerCase()
    const scored: Array<[string, number]> = [
      ["70b", 5],
      ["large", 4],
      ["pro", 3],
      ["v4", 3],
      ["v3", 2],
      ["mini", -1],
      ["small", -1],
      ["nano", -2],
    ]
    for (const [kw, score] of scored) if (mid.includes(kw)) return score
    return 0
  }

  return [...candidates].sort((a, b) => sizeHint(b) - sizeHint(a))[0]
}

function writeEnvFile(provider: string, modelId: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `OPENCODE_MODEL_PROVIDER=${provider}\nOPENCODE_MODEL_ID=${modelId}\n`, "utf8")
}

function parseArgs(argv: string[]) {
  const args = {
    model: undefined as string | undefined,
    exclude: [] as string[],
    out: "/results/discovered-model.env",
    listJson: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--model") args.model = argv[++i]
    else if (a === "--exclude") args.exclude.push(argv[++i])
    else if (a === "--out") args.out = argv[++i]
    else if (a === "--list-json") args.listJson = true
    else if (a === "--auto") continue // no-op / explicit-intent alias, same as the Python original
  }
  return args
}

function main(): number {
  const args = parseArgs(process.argv.slice(2))

  if (args.model) {
    if (!args.model.includes("/")) {
      console.error(`ERROR: --model must be provider/id, got: ${args.model}`)
      return 1
    }
    const slash = args.model.indexOf("/")
    const provider = args.model.slice(0, slash)
    const modelId = args.model.slice(slash + 1)
    writeEnvFile(provider, modelId, args.out)
    console.log(args.model)
    console.error(`Selected directly (no discovery): ${args.model}`)
    return 0
  }

  const excludeIds = new Set(args.exclude)
  const raw = runOpencodeModelsVerbose()
  const records = parseModels(raw)
  if (records.length === 0) {
    console.error(
      "ERROR: no models parsed from 'opencode models --verbose' output. " +
        "CLI output format may have changed -- inspect raw output.",
    )
    return 1
  }

  if (args.listJson) {
    const candidates = [...freeCandidates(records, excludeIds)].sort((a, b) => a.fullId.localeCompare(b.fullId))
    console.log(JSON.stringify(candidates.map((r) => ({ provider: r.provider, model: r.model, full_id: r.fullId }))))
    console.error(`${candidates.length} free candidate(s) listed (from ${records.length} total, ${excludeIds.size} excluded)`)
    return 0
  }

  const selected = autoSelect(records, excludeIds)
  if (!selected) {
    console.error("ERROR: no free, non-excluded candidate selected via auto-select.")
    console.error(`Total models seen: ${records.length}. Excluded: ${[...excludeIds].sort().join(", ")}`)
    return 1
  }

  writeEnvFile(selected.provider, selected.model, args.out)
  console.log(selected.fullId)
  console.error(
    `Selected via discovery (auto): ${selected.fullId} (from ${records.length} candidates, ${excludeIds.size} excluded)`,
  )
  return 0
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main())
}
