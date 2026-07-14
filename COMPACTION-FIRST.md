# COMPACTION-FIRST.md

**Scope note:** this is *not* a copy of Axiom's
`COMPACTION-FIRST-AGENT-INSTRUCTIONS.md`. That document's full text isn't
available here — what exists is a past analysis of its structure (Phase 1
→ Phase 2 → Phase 3, plus a proposed Phase 0), not a verbatim copy, and
reconstructing the original from that analysis would risk asserting
content it never actually contained. This document adapts the same
*pattern* specifically for work on `opencode-ctx-squid`, and should be
treated as this repo's own artifact, not Axiom's.

## The pattern

**Phase 0 — Enumeration.** Before any probe/tool call, enumerate what
actually needs checking — as an explicit list, not reactively as gaps get
noticed mid-task. For this repo specifically: before touching
`store.ts`/`ctx-squid.ts`, enumerate which of the existing 8 tests in
`tests/store.test.ts` cover the code path about to change, and which
don't. "I haven't checked this path" is a Phase 0 output, not a reason to
defer.

**Phase 1 — Local deterministic tooling.** Prefer grep/read/test-run over
a model call wherever the answer already exists in structured local
data. Concretely for this repo: `node --experimental-strip-types --test
tests/store.test.ts` is the standing local-tooling substrate — a change's
correctness claim should be backed by this command's actual output, not
by re-reading the diff and reasoning about whether it looks right.

**Phase 2 — Compaction.** Reduce Phase 1's output to a bounded artifact
before making any judgment call. For this repo: a bare pass/fail count
(`# pass 8 / # fail 0`) plus which specific test(s) changed, not the full
test framework output pasted verbatim.

**Phase 3 — Single model call.** One judgment call over the compacted
Phase 2 artifact — did this change actually work — rather than an LLM
call per intermediate step.

## Why this repo is a live example of the pattern, not just a description of it

The `cachedTotalBytes` optimization is the concrete case: Phase 0 should
have enumerated "does any existing test cover the dangling-entry deletion
path" *before* the change — it didn't, and the gap only surfaced because
Phase 1 (re-running the actual test suite) was still done as a discipline
regardless. The fix — adding a test that specifically exercises disk/index
divergence — is Phase 0 applied retroactively: enumerate the untested
path, then close it, rather than trusting that "8/8 passing" on the old
suite meant the new code was correct.

## Applies to

Any future change to `.opencode/plugins/*.ts` or `.opencode/plugins/lib/*.ts`
in this repo. Test-harness fixture files (`src/*.ts` in
`ctx-squid-test-harness`) are static test data, not covered — no
compaction-first claim is being made about fixture content itself, only
about changes to the plugin logic that fixture data exercises.
