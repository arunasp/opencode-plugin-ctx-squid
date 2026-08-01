// RTK (rule-toolkit) command-aware output filtering.
//
// Filter definitions adapted from OmniRoute's own RTK engine
// (open-sse/services/compression/engines/rtk/, MIT-licensed — unlike
// Opencode-DCP's AGPL, direct adaptation is fine here) — 9 filters
// covering the highest-signal command families for a coding agent
// (git-status, git-diff, tsc, npm/pnpm/yarn install, vitest, pytest,
// jest, go test, and a generic fallback).
//
// Application algorithm is a faithful port of OmniRoute's own
// applyLineFilter (lineFilter.ts), confirmed via direct source read, not
// reimplemented from guesswork:
//   1. stripAnsi (per-filter opt-in)
//   2. dropPatterns — remove matching lines (blacklist)
//   3. includePatterns — if non-empty, keep ONLY matching lines, but
//      only if that leaves at least one line; an include filter that
//      would zero out the whole output is abandoned rather than
//      producing empty text (real safety net in the original, easy to
//      miss)
//   4. collapsePatterns — de-duplicate by trimmed line content among
//      lines matching a collapse pattern specifically (a Set scoped to
//      those lines, not a general whole-text dedup — e.g. repeated
//      stack-trace "at ..." lines collapse to their first occurrence,
//      wherever in the output they appear, not just when consecutive)
//   5. deduplicate (opt-in per filter) — consecutive identical-line runs
//      of length >= 3 collapse to the line once plus a
//      "[line repeated Nx]" marker, real threshold/marker text matching
//      the original
//   6. head/tail line slicing, then a final maxLines safety cap
//
// Stacks with cavemanCompress in messages.transform per the same
// recoverability-gated design already in place: RTK narrows tool output
// to its high-signal lines first, caveman trims filler from what's left.

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

export type RtkRules = {
  includePatterns: string[]
  dropPatterns: string[]
  collapsePatterns: string[]
  deduplicate: boolean
  headLines?: number
  tailLines?: number
  maxLines?: number
  stripAnsi?: boolean
}

export type RtkFilter = {
  id: string
  match: { commands: string[] }
  rules: RtkRules
}

let cachedFilters: RtkFilter[] | undefined

// Loaded via fs, not an ESM JSON import assertion — the assert/with
// syntax for `import data from "./x.json"` shifted between Node
// versions (assert deprecated in favor of with), so reading the file
// directly avoids depending on which side of that shift the running
// Node happens to be on. Cached after first load; filters.json doesn't
// change at runtime.
export function loadRtkFilters(): RtkFilter[] {
  if (cachedFilters) return cachedFilters
  const here = path.dirname(fileURLToPath(import.meta.url))
  const raw = readFileSync(path.join(here, "rtk-filters", "filters.json"), "utf8")
  cachedFilters = JSON.parse(raw) as RtkFilter[]
  return cachedFilters
}

function compilePatterns(patterns: string[]): RegExp[] {
  const out: RegExp[] = []
  for (const p of patterns) {
    try {
      out.push(new RegExp(p, "i"))
    } catch {
      // Malformed pattern in a filter definition — skip it rather than
      // let one bad regex take down the whole filter.
    }
  }
  return out
}

function stripAnsiCodes(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
}

export function matchRtkFilter(filters: RtkFilter[], command: string): RtkFilter | undefined {
  for (const filter of filters) {
    for (const pattern of filter.match.commands) {
      try {
        if (new RegExp(pattern, "i").test(command)) return filter
      } catch {
        continue
      }
    }
  }
  return undefined
}

export function applyRtkFilter(filter: RtkFilter, text: string): string {
  const { rules } = filter
  let lines = text.split(/\r?\n/)
  // A single trailing newline in the input produces a trailing empty
  // string from split() — a splitting artifact, not a real blank line
  // the tool actually printed. Dropped unconditionally so it doesn't
  // masquerade as content (e.g. get caught, or not, by collapsePatterns
  // matching blank lines) or reappear as a stray trailing newline on
  // join. Standard tool output always ends this way, so this is the
  // common case, not an edge case.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()

  if (rules.stripAnsi) {
    lines = lines.map(stripAnsiCodes)
  }

  const dropPatterns = compilePatterns(rules.dropPatterns)
  if (dropPatterns.length > 0) {
    lines = lines.filter((line) => !dropPatterns.some((p) => p.test(line)))
  }

  const includePatterns = compilePatterns(rules.includePatterns)
  if (includePatterns.length > 0) {
    const kept = lines.filter((line) => includePatterns.some((p) => p.test(line)))
    if (kept.length > 0) lines = kept
    // else: whitelist matched nothing — abandoned, keep prior lines,
    // matching the real engine's own safety behavior exactly.
  }

  const collapsePatterns = compilePatterns(rules.collapsePatterns)
  if (collapsePatterns.length > 0) {
    const seen = new Set<string>()
    lines = lines.filter((line) => {
      if (!collapsePatterns.some((p) => p.test(line))) return true
      const key = line.trim()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  if (rules.deduplicate) {
    lines = deduplicateRepeatedLines(lines)
  }

  const { headLines, tailLines } = rules
  const total = lines.length
  if (headLines !== undefined && tailLines !== undefined && total > headLines + tailLines) {
    lines = [
      ...lines.slice(0, headLines),
      `... (${total - headLines - tailLines} lines omitted)`,
      ...(tailLines > 0 ? lines.slice(-tailLines) : []),
    ]
  } else if (headLines !== undefined && tailLines === undefined && total > headLines) {
    lines = [...lines.slice(0, headLines), `... (${total - headLines} lines omitted)`]
  } else if (tailLines !== undefined && headLines === undefined && total > tailLines) {
    lines = [`... (${total - tailLines} lines omitted)`, ...(tailLines > 0 ? lines.slice(-tailLines) : [])]
  }

  if (rules.maxLines !== undefined && lines.length > rules.maxLines) {
    const dropped = lines.length - rules.maxLines
    lines = [...lines.slice(0, rules.maxLines), `... (${dropped} lines truncated)`]
  }

  return lines.join("\n")
}

// Consecutive identical-line runs of length >= 3 collapse to the line
// once, plus a "[line repeated Nx]" marker — real threshold and marker
// text matching OmniRoute's own deduplicateRepeatedLines exactly.
// Blank-line runs are exempt (a blank line carries no signal either way,
// collapsing it isn't meaningful the way a repeated real line is).
function deduplicateRepeatedLines(lines: string[]): string[] {
  const threshold = 3
  const output: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    let runLength = 1
    while (i + runLength < lines.length && lines[i + runLength] === line) runLength++

    if (line.trim() && runLength >= threshold) {
      output.push(line)
      output.push(`[line repeated ${runLength - 1}x]`)
      i += runLength
      continue
    }

    output.push(line)
    i += 1
  }
  return output
}
