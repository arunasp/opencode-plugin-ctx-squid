# VERSIONING.md

Semantic versioning (`MAJOR.MINOR.PATCH`) applied to the repo as a whole
via git tags. Adapted from `opencode-model-eval`'s own `VERSIONING.md`
convention, with the criteria redefined against this repo's own
environment contract rather than copied — model-eval's contract is a
results schema and Dockerfile build-arg interface; this repo's is the
plugin's tool surface, config schema, and on-disk store format.

- **MAJOR** — breaking change to the environment contract:
  - `ctx-squid.jsonc`'s config schema (a key renamed, removed, or its
    meaning changed — adding a new key with a safe default is not this)
  - the on-disk store format under `.opencode/ctx-squid-store/` (old
    data becomes unreadable or misinterpreted by new code)
  - a tool's name or its args schema (`ctx_recall`, `ctx_search`,
    `ctx_status`, `ctx_compact_now`) — a model or script already calling
    these breaks
  - `test-harness/`'s own contract with the plugin one directory up
    (currently: byte-identical `.opencode/plugins/` snapshot, checked via
    `diff -rq`) changing shape
- **MINOR** — new capability that doesn't break existing usage: a new
  hook wired in, a new tool added, a new config key with a default that
  preserves current behavior, `test-harness/` gaining new scripts or
  scenarios.
- **PATCH** — bug fixes, doc corrections, dependency-free — there's no
  dependency version to bump here by definition, so this category is
  narrower than model-eval's own.

## What gets tagged

Tag `main` at the commit where a version boundary is reached. Patch sets
delivered per the `apply-batch-N.sh` convention (see repo root
`README.md` "Delivery") are named for the batch, not the version — the
tag is a separate, deliberate act once a batch (or a run of them) is
confirmed merged and stable, not automatic per-batch.

## Current state

Never tagged. Real origin/main as of this writing is the Stage-1 MVP
only (dedup, cold store, staleness tagging, `ctx_recall`/`ctx_search`/
`ctx_status`) — a reasonable `v0.1.0` in hindsight, but retroactively
tagging it now, after batches 1–3 are already built locally, would mean
tagging a commit that's about to be several batches behind within the
same session. Not done for that reason — same judgment call
`opencode-model-eval`'s own `VERSIONING.md` made about its own
never-tagged `v0.1.0`.

Batches 1–3 (compression layer + native-compact hardening, the two-tier
content-addressed/session-scoped store rewrite, and the `test-harness/`
merge + model-discovery port) are all held pending confirmation they're
applied to origin/main — see repo root `README.md` "Known open items"
for what's real vs. designed-not-built. Once applied, the two-tier store
rewrite specifically is MAJOR-worthy by the rule above: it changes the
on-disk format under `.opencode/ctx-squid-store/` incompatibly (old
single-file `index.json` vs. the new `content-index.json` +
`sessions/*/index.json` split) — the first real tag should land at or
after that point, as `v1.0.0`, not `v0.1.0`: there's no earlier tagged
state whose "minimal checkpoint" promise a MINOR bump would need to
respect, and a store-format break is exactly what MAJOR is for.
