import { test } from "node:test"
import assert from "node:assert/strict"
import { loadRtkFilters, matchRtkFilter, applyRtkFilter } from "../.opencode/plugins/lib/rtk.ts"

test("loadRtkFilters loads all 9 real filters", () => {
  const filters = loadRtkFilters()
  assert.equal(filters.length, 9)
  assert.ok(filters.some((f) => f.id === "git-status"))
  assert.ok(filters.some((f) => f.id === "generic-output"))
})

test("matchRtkFilter picks the right filter by command", () => {
  const filters = loadRtkFilters()
  assert.equal(matchRtkFilter(filters, "git status")?.id, "git-status")
  assert.equal(matchRtkFilter(filters, "git diff HEAD~1")?.id, "git-diff")
  assert.equal(matchRtkFilter(filters, "npx vitest run")?.id, undefined, "no filter's command regex matches bare 'npx vitest run' -- only 'vitest'/'npm test:vitest' prefixes do")
  assert.equal(matchRtkFilter(filters, "vitest run")?.id, "test-vitest")
  assert.equal(matchRtkFilter(filters, "go test ./...")?.id, "test-go")
})

test("matchRtkFilter returns undefined for an unrecognized command (generic-output has no command patterns, must be selected explicitly by the caller as a fallback)", () => {
  const filters = loadRtkFilters()
  assert.equal(matchRtkFilter(filters, "some-random-tool --flag"), undefined)
})

// Real input/expected pairs taken directly from OmniRoute's own filter
// test fixtures (MIT-licensed) -- these are their regression tests,
// reused here as ours: if this port's algorithm matches the original,
// these pass without modification.

test("git-diff: real OmniRoute fixture — keeps diff/hunk/changed lines verbatim, drops index/---/+++ metadata", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "git-diff")!
  const input = 'diff --git a/a.ts b/a.ts\n@@ -1,2 +1,2 @@\n-console.log("old")\n+console.log("new")\n'
  const expected = 'diff --git a/a.ts b/a.ts\n@@ -1,2 +1,2 @@\n-console.log("old")\n+console.log("new")'
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("build-typescript: real OmniRoute fixture — keeps TS error lines and the Found-N-errors summary", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "build-typescript")!
  const input = "src/a.ts:1:1 - error TS2322: Type string is not assignable\nFound 1 error.\n"
  const expected = "src/a.ts:1:1 - error TS2322: Type string is not assignable\nFound 1 error."
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("generic-output: real OmniRoute fixture — drops blank lines, keeps error/traceback content", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "generic-output")!
  const input = "\nError: boom\n\nTraceback (most recent call last):\n  file.py:1\n"
  const expected = "Error: boom\nTraceback (most recent call last):\n  file.py:1"
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("test-jest: real OmniRoute fixture — PASS lines dropped, FAIL+summary kept, non-matching Error line dropped by the whitelist", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "test-jest")!
  const input =
    "PASS src/a.test.ts\nFAIL src/b.test.ts\nError: boom\nTest Suites: 1 failed, 1 passed\nTests: 1 failed, 1 passed\n"
  const expected = "FAIL src/b.test.ts\nTest Suites: 1 failed, 1 passed\nTests: 1 failed, 1 passed"
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("test-vitest: real OmniRoute fixture — passing (✓) line dropped, failing (❯/FAIL) + Error + summary kept", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "test-vitest")!
  const input =
    " ✓ src/a.test.ts (1)\n ❯ src/b.test.ts (1)\n FAIL src/b.test.ts > fails\nError: boom\nTest Files 1 failed | 1 passed\nTests 1 failed | 1 passed\n"
  const expected =
    " ❯ src/b.test.ts (1)\n FAIL src/b.test.ts > fails\nError: boom\nTest Files 1 failed | 1 passed\nTests 1 failed | 1 passed"
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("test-pytest: real OmniRoute fixture — FAILED/E-lines/summary kept verbatim", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "test-pytest")!
  const input =
    "FAILED tests/test_a.py::test_a - AssertionError\nE assert 1 == 2\n================ 1 failed, 2 passed ================\n"
  const expected =
    "FAILED tests/test_a.py::test_a - AssertionError\nE assert 1 == 2\n================ 1 failed, 2 passed ================"
  assert.equal(applyRtkFilter(filter, input), expected)
})

test("test-go: real OmniRoute fixture — === RUN collapsed away, FAIL/panic/test-file lines kept", () => {
  const filters = loadRtkFilters()
  const filter = filters.find((f) => f.id === "test-go")!
  const input = "=== RUN TestA\n--- FAIL: TestA (0.00s)\n    a_test.go:1: boom\nFAIL\t./pkg\t0.1s\n"
  const expected = "--- FAIL: TestA (0.00s)\n    a_test.go:1: boom\nFAIL\t./pkg\t0.1s"
  assert.equal(applyRtkFilter(filter, input), expected)
})

// Tests for behavior not covered by a borrowed fixture — the safety
// nets and the two rewritten-from-source mechanisms specifically.

test("includePatterns whitelist is abandoned (not emptied) if it would match nothing", () => {
  const filter = {
    id: "test",
    match: { commands: [] },
    rules: { includePatterns: ["NEVER_MATCHES_ANYTHING"], dropPatterns: [], collapsePatterns: [], deduplicate: false },
  }
  const input = "line one\nline two\n"
  assert.equal(applyRtkFilter(filter, input), input.replace(/\n$/, ""))
})

test("deduplicate: a run of >=3 identical lines collapses to the line + a repeated-Nx marker, matching OmniRoute's own threshold and marker text exactly", () => {
  const filter = {
    id: "test",
    match: { commands: [] },
    rules: { includePatterns: [], dropPatterns: [], collapsePatterns: [], deduplicate: true },
  }
  const input = "start\nsame\nsame\nsame\nsame\nend"
  const result = applyRtkFilter(filter, input)
  assert.equal(result, "start\nsame\n[line repeated 3x]\nend")
})

test("deduplicate: a run of only 2 identical lines is left alone (threshold is 3, not 2)", () => {
  const filter = {
    id: "test",
    match: { commands: [] },
    rules: { includePatterns: [], dropPatterns: [], collapsePatterns: [], deduplicate: true },
  }
  const input = "a\nb\nb\nc"
  assert.equal(applyRtkFilter(filter, input), input)
})

test("collapsePatterns dedups by trimmed line content among matching lines specifically, not the whole text, and not just consecutive occurrences", () => {
  const filter = {
    id: "test",
    match: { commands: [] },
    rules: { includePatterns: [], dropPatterns: [], collapsePatterns: ["^\\s*at "], deduplicate: false },
  }
  const input = "real content\n  at foo.js:1\nmore content\n  at foo.js:1\nfinal content"
  const result = applyRtkFilter(filter, input)
  assert.equal(result, "real content\n  at foo.js:1\nmore content\nfinal content", "second identical 'at' line drops even though non-adjacent to the first")
})

test("headLines+tailLines slicing reports an accurate omitted count", () => {
  const filter = {
    id: "test",
    match: { commands: [] },
    rules: { includePatterns: [], dropPatterns: [], collapsePatterns: [], deduplicate: false, headLines: 2, tailLines: 2 },
  }
  const input = Array.from({ length: 20 }, (_, i) => `line-${i}`).join("\n")
  const result = applyRtkFilter(filter, input)
  const lines = result.split("\n")
  assert.equal(lines[0], "line-0")
  assert.equal(lines[1], "line-1")
  assert.equal(lines[2], "... (16 lines omitted)")
  assert.equal(lines[3], "line-18")
  assert.equal(lines[4], "line-19")
})
