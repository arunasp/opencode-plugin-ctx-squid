# COMPACTION-FIRST.md (opencode-ctx-squid)

**Provenance:** adapted from Arunas's `COMPACTION-FIRST-AGENT-INSTRUCTIONS.md`
(Axiom, 2026-07-04), which the earlier version of this file in this repo
had reconstructed from memory rather than the actual text — that
reconstruction has been replaced with a real adaptation of the original
document, provided in full on 2026-07-14.

## Purpose

For any change to this repo — a plugin edit, a config change, a new
tool — minimize model judgment calls by pushing everything deterministic
into local scripted verification first. The model (Claude, or whoever's
working on this repo) gets invoked once, at the end, on the fully
compacted output of that verification. Not once per file touched, not
once per line of reasoning.

## Core Rule

> **Do the work first. Ask the model last.**

For this repo specifically, "the work" almost always means: **run
`node --experimental-strip-types --test tests/store.test.ts`.** That's
the local deterministic substrate every change here should be verified
against before any claim about correctness gets made. Not:

```
[edit code] → [reason about whether it looks right] → [claim it works]
```

But:

```
[edit code] → [run the actual test suite] → [compact: pass/fail count + which tests] → [one judgment call: does this change actually work]
```

## Workflow Structure, applied to this repo

### 1. Local Tooling Phase (no model calls)

- Run the test suite: `node --experimental-strip-types --test tests/store.test.ts`.
- Diff what changed: which function, which test(s) exercise that function.
- Check test *coverage* of the change, not just pass/fail — does an
  existing test actually exercise the modified code path, or does
  "8/8 passing" just mean nothing broke that was already covered?

### 2. Compaction Phase (no model calls)

Reduce to the smallest bounded artifact that still contains what's
needed to judge the change:

- Pass/fail count (`# pass 8 / # fail 0`), not the full test runner output.
- Which specific test(s) are new or changed, and which code path each one
  actually exercises — not a general "tests still pass" claim.
- If a code path was touched with *no* corresponding test coverage, that
  gap is itself the compacted artifact — not something to paper over with
  "should be fine."

### 3. Single Model Call Phase

Only now: given the compacted pass/fail + coverage artifact, judge
whether the change is actually correct — and if a gap was found, decide
whether it needs a new test before the change is considered done, not
after.

### 4. Output Phase

Commit, with a message that states what the compacted artifact actually
showed (test count before/after, what specifically got covered) — not a
narrative description of intent.

## Why this repo is a live example, not just a description

The `cachedTotalBytes` optimization is the concrete case on record.
Phase 1 (re-running the suite) was done — 7/7 passed. But Phase 0-style
enumeration of *what the change touched* wasn't done first: the dangling-
entry deletion path in `get()` had no test exercising it, so "7/7 passing"
didn't actually validate the new decrement logic — it just confirmed
nothing *already covered* broke. The gap surfaced only because a
retrospective check ("does any test actually hit this path") was run
afterward, producing an 8th test that specifically does. That retrospective
check is what Phase 1/2 should catch *before* a change is called done, not
after.

## When it's OK to break this

- **Genuine judgment call with no local-tooling substitute** — e.g.
  deciding whether a design tradeoff (LRU vs. GDSF, 100 MB vs. some other
  cap) is right. No test suite answers that; it's reasoning, not
  verification, and belongs in a single model call, not zero.
- **The compacted artifact would lose signal a full test-runner trace
  actually needed** — widen it rather than lossy-summarize, but still aim
  for one pass through, not a call per line of output.

If skipping local verification for a given change, say explicitly why
`node --experimental-strip-types --test tests/store.test.ts` couldn't
answer the question — don't skip it by default.

## Practical checklist before claiming a change works

1. Did I run the actual test suite, not just read the diff and reason
   about it? → if not, do that first.
2. Does an existing test actually exercise the changed path, or only
   adjacent ones? → if only adjacent, that's a coverage gap, not a pass.
3. Is what's left a genuine judgment call (design tradeoff, correctness
   argument a test can't express)? → that's the one model call this
   change needs.
4. If not #3, there's no judgment call left to make — the test output
   already answered it.

## Applies to

Any change to `.opencode/plugins/*.ts` or `.opencode/plugins/lib/*.ts`.
Test-harness fixture files (`src/*.ts` in `ctx-squid-test-harness`) are
static test data, not covered — no compaction-first claim applies to
fixture content itself, only to plugin logic changes the fixtures exercise.
