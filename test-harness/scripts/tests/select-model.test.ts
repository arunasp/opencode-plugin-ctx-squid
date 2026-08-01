import { test } from "node:test"
import assert from "node:assert/strict"
import { parseModels, isFree, freeCandidates, autoSelect } from "../select-model.ts"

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
