# Credits

Where a design, algorithm, or convention in this repo was adapted from
another open-source project, rather than invented here — full list,
with what specifically was taken and under what license. Inline
comments at each site (grep for the project name) point back here.

## Opencode-DCP

**github.com/Opencode-DCP/opencode-dynamic-context-pruning** —
AGPL-3.0-or-later.

Copyleft license — no source code from this project was copied into
ctx-squid (which is MIT). Everything below was reimplemented
independently from reading and understanding the *idea*, not the code.

- **Real sessionID derivation inside `experimental.chat.messages.transform`**
  (`.opencode/plugins/ctx-squid.ts`): that hook receives no `sessionID`
  of its own. DCP solves this by reading `lastUserMessage.info.sessionID`
  directly off the messages array it's already given, rather than
  tracking a separate best-effort guess from a different hook. Confirmed
  independently against the real published `@opencode-ai/sdk` types
  before adopting it, not trusted on DCP's own looser typing.
- Deep source scan also surfaced (documented, not adopted): a
  model-triggered `compress` tool + nudge system as an alternative to
  ctx-squid's fully automatic compression (considered and deliberately
  not used — see project decisions on model-discretionary enforcement);
  the real `event` and `config` plugin hooks; `experimental.text.complete`;
  an `INTERNAL_AGENT_SIGNATURES` pattern for skipping injection into
  opencode's own internal sessions (ctx-squid's own version of this uses
  a different, more precise mechanism — see below).

## opencode-agent-memory

**github.com/joshuadavidthomas/opencode-agent-memory** — MIT.

- **Memory-block design** (`.opencode/plugins/lib/store.ts`): Letta-style
  blocks, two real scopes (global vs. project), a per-block character
  limit and a `readOnly`/pinned flag both enforced on write, and
  deterministic ordering for prompt-cache-friendly injection. Storage
  layer only in ctx-squid so far — reimplemented independently in this
  repo's own two-tier `ColdStore`, not copied, but the shape of the idea
  (scopes, limit, pinning, ordering) is directly credited here.
- Its **journal** feature (local-embedding semantic search via
  `@huggingface/transformers`, an ONNX model run in-process) was
  reviewed and is a documented, not-yet-adopted option for `ctx_search`
  — real dependency tradeoff against this repo's own dependency-free
  commitment, not decided by default.

## OmniRoute

**github.com/diegosouzapw/OmniRoute** — MIT.

- **RTK filter catalog and application algorithm**
  (`.opencode/plugins/lib/rtk.ts`,
  `.opencode/plugins/lib/rtk-filters/filters.json`): 9 filters
  (git-status, git-diff, tsc, npm/pnpm/yarn install, vitest, pytest,
  jest, go test, a generic fallback) and the filtering algorithm itself
  (include/drop/collapse pattern semantics, the deduplicate-repeated-lines
  behavior and its exact threshold/marker text) are a direct adaptation
  of OmniRoute's real `open-sse/services/compression/engines/rtk/`
  implementation, read from source, not guessed from its docs. MIT
  license permits this directly. Seven of ctx-squid's own RTK tests
  reuse OmniRoute's real input/expected fixtures verbatim.
- Also documented via this scan, not built into ctx-squid: an
  exact-match (not actually "semantic" despite the name) response cache
  keyed on `sha256(model+messages+temperature+top_p)`, gated on
  `temperature===0` — a real idea, gated on ctx-squid's own
  not-yet-built fetch-interception layer, since it requires skipping an
  outbound API call entirely, which no current plugin hook can do.

## opencode-model-eval

**github.com/arunasp/opencode-model-eval** — a sibling project by the
same author as this repo, not a third-party dependency, but credited
the same way since real, working logic was ported rather than
reinvented.

- `test-harness/scripts/select-model.ts`: direct TypeScript port of
  `discover_and_select_model.py` (same `opencode models --verbose`
  parsing, free-tier heuristic, auto-select size heuristic).
- `test-harness/Makefile` and `test-harness/scripts/check-requirements.sh`:
  ported from the real Makefile and `check-requirements.sh` in that
  repo, rescoped to what this harness actually has.
- `VERSIONING.md`: adapted from that repo's own real versioning
  convention, with the MAJOR/MINOR/PATCH criteria redefined against
  this repo's own environment contract rather than copied verbatim.
- The `server`/`client` Docker Compose split
  (`test-harness/docker/docker-compose.yml`) mirrors that repo's real
  `server`/`eval` architecture.

## Squid

The overall cold-store design (`.opencode/plugins/lib/store.ts`) is
explicitly modeled on Squid's own `cache_dir` conventions — content-
addressed storage, LRU-by-recency eviction, an orphan/pinned-object
concept — not a specific open-source codebase, but a decades-old,
widely-documented caching architecture (squid-cache.org). Cited by name
throughout this repo's comments and `README.md`'s "Retention policy
detail" for exactly that reason — it's the design lineage, not a code
source.
