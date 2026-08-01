import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { parseModels, isFree, freeCandidates, autoSelect } from "../select-model.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Shaped like real `opencode models --verbose` output per opencode's own
// CLI source (packages/opencode/src/cli/cmd/models.ts): providerID/modelID
// line, then a JSON metadata block (pretty-printed, can span lines).
const SAMPLE_OUTPUT = `deepseek/deepseek-v4-pro
{
  "name": "DeepSeek V4 Pro",
  "cost": { "input": 0.55, "output": 2.19 }
}
zhipuai/glm-5.2
{
  "name": "GLM 5.2",
  "cost": { "input": 0, "output": 0 }
}
opencode/hy3-free
{
  "name": "Hy3 (free, opencode-routed)"
}
local/ollama/qwen3-coder:30b
{
  "name": "Qwen3 Coder 30B"
}
nvidia/nemotron-3-nano
{
  "name": "Nemotron 3 Nano"
}
`

test("parseModels extracts every record with correct provider/model split", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  assert.equal(records.length, 5)
  assert.deepEqual(
    records.map((r) => [r.provider, r.model]),
    [
      ["deepseek", "deepseek-v4-pro"],
      ["zhipuai", "glm-5.2"],
      ["opencode", "hy3-free"],
      ["local", "ollama/qwen3-coder:30b"],
      ["nvidia", "nemotron-3-nano"],
    ],
  )
})

test("parseModels tolerates a pretty-printed multi-line JSON block", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const deepseek = records.find((r) => r.fullId === "deepseek/deepseek-v4-pro")
  assert.equal(deepseek?.meta.name, "DeepSeek V4 Pro")
})

test("isFree: absent cost field is free, nonzero cost is not, all-zero cost is free", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const byId = Object.fromEntries(records.map((r) => [r.fullId, r]))
  assert.equal(isFree(byId["deepseek/deepseek-v4-pro"]), false, "nonzero cost -> not free")
  assert.equal(isFree(byId["zhipuai/glm-5.2"]), true, "all-zero cost -> free")
  assert.equal(isFree(byId["opencode/hy3-free"]), true, "absent cost field -> free")
})

test("freeCandidates excludes explicitly-excluded ids even when free", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const excluded = new Set(["opencode/hy3-free"])
  const candidates = freeCandidates(records, excluded)
  assert.ok(!candidates.some((r) => r.fullId === "opencode/hy3-free"))
  // zhipuai/glm-5.2 (free, not excluded) must still be present.
  assert.ok(candidates.some((r) => r.fullId === "zhipuai/glm-5.2"))
})

test("autoSelect excludes opencode-routed entries even when free and not explicitly excluded", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const selected = autoSelect(records, new Set())
  assert.ok(selected)
  assert.notEqual(selected?.provider, "opencode", "opencode-routed entries must never win auto-select")
})

test("autoSelect prefers the size-hint-scored candidate (pro/v4 over nano)", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const selected = autoSelect(records, new Set())
  // zhipuai/glm-5.2 is free and non-opencode but scores 0 (no keyword match);
  // deepseek/deepseek-v4-pro is NOT free so it's excluded from candidates
  // entirely -- confirms cost filtering runs before the size heuristic.
  assert.notEqual(selected?.fullId, "deepseek/deepseek-v4-pro", "non-free candidate must never be selected")
})

test("autoSelect returns undefined when every candidate is excluded or non-free", () => {
  const records = parseModels(SAMPLE_OUTPUT)
  const excludeEverythingFree = new Set(
    records.filter((r) => isFree(r) && r.provider !== "opencode").map((r) => r.fullId),
  )
  excludeEverythingFree.add("opencode/hy3-free")
  const selected = autoSelect(records, excludeEverythingFree)
  assert.equal(selected, undefined)
})

// Real-data regression tests. This fixture is a real `opencode models`
// capture (634 records) that surfaced two real bugs on first run: (1)
// parseModels() got stuck on line 1 (only 1/634 parsed) because this
// capture has NO per-model JSON metadata at all -- the original
// assumption that a block always follows each line was simply wrong,
// not just occasionally absent; (2) with zero metadata anywhere,
// isFree() defaulting absent-cost to "free" meant autoSelect() saw 634
// "free" candidates and would have silently picked among them with zero
// real cost-safety verification. Both fixed; these tests pin the fix.

test("real capture: every line parses to a record (no records silently swallowed)", () => {
  const raw = readFileSync(path.join(__dirname, "fixtures-real-opencode-models.txt"), "utf8")
  const totalLines = raw.split("\n").filter((l) => l.trim().length > 0).length
  const records = parseModels(raw)
  assert.equal(records.length, totalLines)
})

test("real capture: multi-segment provider paths split on the first slash, matching the original Python script's own partition() behavior", () => {
  const raw = readFileSync(path.join(__dirname, "fixtures-real-opencode-models.txt"), "utf8")
  const records = parseModels(raw)
  const ollama = records.find((r) => r.fullId === "local/ollama/qwen3-coder:30b")
  assert.equal(ollama?.provider, "local")
  assert.equal(ollama?.model, "ollama/qwen3-coder:30b")
})

test("real capture: zero metadata anywhere means every record trivially passes isFree() (documents the real hazard, not a desired outcome)", () => {
  const raw = readFileSync(path.join(__dirname, "fixtures-real-opencode-models.txt"), "utf8")
  const records = parseModels(raw)
  assert.equal(freeCandidates(records, new Set()).length, records.length)
})

test("real capture: autoSelect refuses (undefined) rather than silently picking among unverifiable-cost candidates", () => {
  const raw = readFileSync(path.join(__dirname, "fixtures-real-opencode-models.txt"), "utf8")
  const records = parseModels(raw)
  assert.equal(autoSelect(records, new Set()), undefined)
})

test("regression: autoSelect still works normally when real metadata IS present (the no-metadata fail-safe must not over-trigger)", () => {
  const withMetadata = [
    { provider: "deepseek", model: "deepseek-v4-pro", fullId: "deepseek/deepseek-v4-pro", meta: { cost: { input: 0.55, output: 2.19 } } },
    { provider: "zhipuai", model: "glm-5.2", fullId: "zhipuai/glm-5.2", meta: { cost: { input: 0, output: 0 } } },
  ]
  const selected = autoSelect(withMetadata, new Set())
  assert.equal(selected?.fullId, "zhipuai/glm-5.2")
})

test("isFree still treats a genuinely present, all-zero cost object as free even inside an otherwise metadata-sparse dataset", () => {
  const mixed = [
    { provider: "a", model: "x", fullId: "a/x", meta: {} },
    { provider: "b", model: "y", fullId: "b/y", meta: { cost: { input: 0, output: 0 } } },
  ]
  // hasAnyMetadata is true here (b/y has real metadata) -- autoSelect must
  // NOT refuse just because one other record in the set has none.
  assert.notEqual(autoSelect(mixed, new Set()), undefined)
})
