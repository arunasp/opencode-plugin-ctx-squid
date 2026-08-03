# opencode-ctx-squid

A deterministic, Squid-inspired context-management plugin for [opencode](https://opencode.ai).

Deduplicates repeat read/grep calls, tags stale cold-store entries when a
file is written, and gives the model an on-demand `ctx_recall` /
`ctx_search` path to prior tool output — all without an LLM call deciding
any of it.

---

## What this does

- **Read-tool deduplication.** If `read`/`grep` is called twice with
  identical arguments in the same session, the second call is blocked
  before it runs and the model is told to call `ctx_recall` instead —
  no redundant tool execution, no redundant token cost.
- **Cold storage.** Every read/grep result is written to a local,
  size-capped store (`.opencode/ctx-squid-store/`), keyed by a stable
  block ID.
- **Staleness tagging.** When `write`/`edit`/`apply_patch` completes
  against a path, any cold block recorded against that same path is
  flagged stale immediately — a stale block will not be used to satisfy
  a dedup short-circuit, and a stale flag is visible in `ctx_search`
  results.
- **Squid-derived eviction.** The cold store defaults to a 100 MB cap
  (Squid's own `cache_dir` default) and evicts stale-first, then
  least-recently-recalled, when the cap is hit. Fully deterministic —
  no judgment call, no LLM involvement.
- **`ctx_status` tool** — reports store size, block count, stale count,
  and this session's tallied tool-output token estimate.

## Compression (Layer 2, revised)

The original design assumed a plugin could retroactively replace
already-executed tool output in the live conversation with a placeholder
via `tool.execute.after` — that specific path is confirmed dead:
[anomalyco/opencode#13574](https://github.com/anomalyco/opencode/issues/13574)
(closed "not planned") — mutations to `output.output` in that hook are
silently ignored, because the code path that builds what the model
actually sees reads `result.content`, not `result.output`.

A different hook achieves an equivalent (arguably better) result:
`experimental.chat.messages.transform` sees and can mutate the *entire*
session history right before each LLM call. Real-world confirmation this
mutation actually propagates (not just compiles): third-party plugins
`Opencode-DCP/opencode-dynamic-context-pruning` and `obra/superpowers`
both depend on it in production. `ctx-squid.ts` now uses it for:

- **Progressive, budget-gated compression.** Does nothing until estimated
  session tokens exceed `compressTriggerRatio` of the model's real
  `limit.context` — keeps prompt-cache prefixes stable for the common
  case (avoid re-triggering LLM re-reads of unchanged history).
- **Two tiers, asymmetric by recoverability.** The most recent
  `compressRecentTurns` messages are always verbatim. Older plain
  text (user/assistant prose) only ever gets whitespace-level `lite`
  compression — zero semantic loss, since there's no cold-store backup to
  fall back on. Older **tool output that ctx-squid already cold-stored**
  (every tool's output now, see "Compaction hardening" below — not just
  `dedupReadTools`) gets RTK command-aware filtering (`lib/rtk.ts`, 9
  filters ported from OmniRoute's real filtering algorithm) and, past
  `compressLiteBandTurns`, lossy `caveman` filler-trimming on top of
  that — safe to be aggressive here specifically because `ctx_recall` can
  always fetch the untouched original back.
- **Truncation is universal**, cold-store-backed or not (head+tail kept,
  noisy middle elided) — the one operation every context-compression
  plugin in the ecosystem converges on, recoverable or not. For anything
  RTK recognizes, RTK's own per-command-family head/tail/max-lines tuning
  replaces the generic version.
- **Skipped entirely for opencode's own internal sessions** (title
  generation, native compaction summarization) — real, confirmed agent
  names (`title`/`compaction`/`summary`) via `chat.params`'s `agent`
  field, not a system-prompt string match. Compressing what a
  summarizer itself is reading would work against its own job.

`experimental.session.compacting` is also now used to append a
compaction-prompt hardening note (`compactionHardeningEnabled`, on by
default): tells the native LLM-summarizer to preserve structured/JSON-like
state verbatim rather than narrating around it — a direct response to a
real observed failure where a compaction summary silently dropped a
42-item unresolved-violations object and inverted a mount-state claim.
This has a mechanical half too, not just the prompt ask: every tool's
output is cold-stored now (see above), so `ctx_recall`/`ctx_search`
recoverability never actually depends on whether the summarizer followed
that instruction — the raw data is safe on disk regardless.

`experimental.chat.system.transform` is confirmed to have the *same*
mutation-discarded bug as `tool.execute.after` for at least one real
report —
[anomalyco/opencode#17100](https://github.com/anomalyco/opencode/issues/17100)
(closed "not planned") — but real, released software
(`joshuadavidthomas/opencode-agent-memory`) bets its entire feature on
this same hook working, in production. Net: genuinely unresolved, not
confirmed dead — evidence exists both ways, no live test performed by
this project either way. Deliberately not used here for anything
load-bearing until that's settled.

`ctx_compact_now` (new tool, off by default — `forcedCompactionEnabled`)
calls `client.session.summarize()` directly, bypassing opencode's native
`isOverflow()` auto-trigger — which is unreliable for models missing
`limit.input` metadata. Manual escape hatch, real API cost, not automatic.

Both of opencode's own native compaction paths
(`packages/opencode/src/session/compaction.ts` — token-threshold pruning,
and `packages/core/src/session/compaction.ts` — anchored-summary
template) continue to run unmodified alongside all of the above; nothing
here disables or replaces them, it only shrinks what they see and hardens
what they produce.

Also not implemented: semantic/embedding search. `ctx_search` is a plain
keyword lookup over tool name and file path — an inverted index, not a
vector index. Deliberate: zero embedding cost, zero LLM cost for the
search step itself, at the cost of missing paraphrased queries.

## Memory blocks (storage layer only)

`ColdStore` gained a third storage concern, separate from the two-tier
recall/dedup design above: label-keyed, not content-addressed, not
session-scoped — the point is visibility across every session and
surviving compaction, not per-session recoverability. Pattern is Letta-
style (`opencode-agent-memory`'s own design), reimplemented independently
here rather than copied.

Two real scopes: `global` (`~/.config/opencode/ctx-squid-memory/`,
independent of any one project) and `project` (`<root>/memory/`, this
project only). Both a per-block character `limit` and a `readOnly`
(pinned) flag are enforced **mechanically** on write — a write that
exceeds its limit, or targets a pinned block, fails outright rather than
silently succeeding or truncating. `replaceInMemoryBlock` does a
targeted find/replace within a block instead of requiring a full
overwrite, and goes through the same enforcement. `listMemoryBlocks`
returns a deterministic global-then-alphabetical order, for prompt-cache
friendliness whenever this does get swept into context.

What's **not** built: the actual injection (sweeping blocks into
`output.system` via `experimental.chat.system.transform`) and the tools
to let a model read/write them. Gated on confirming that hook's
mutations actually reach the model live — see the compression section
above. The storage layer doesn't depend on that being resolved, which is
why it's built now regardless.

---

## Install

Final layout once installed, either path below:

```
your-project/
├── .opencode/
│   ├── ctx-squid.jsonc          # config, edit as needed
│   └── plugins/
│       ├── ctx-squid.ts
│       └── lib/
│           ├── store.ts
│           ├── estimate.ts
│           └── compress.ts
```

opencode loads local plugin files automatically at startup — no
`opencode.json` entry needed for local files (see
[opencode's plugin docs](https://opencode.ai/docs/plugins/) — that entry
is only required for npm-distributed plugins). No `package.json` is
needed in `.opencode/` either — this plugin is deliberately
dependency-free (`node:fs`, `node:path`, a hand-rolled FNV-1a hash; no
tokenizer library, no SQLite driver).

### Option A — from the tarball

```bash
# 1. Extract wherever you keep local plugin sources
tar -xzf opencode-ctx-squid.tar.gz -C ~/src/
cd ~/src/opencode-ctx-squid

# 2. Run the test suite before deploying anything — verify, don't assume
node --experimental-strip-types --test tests/*.test.ts
# expect: "# pass 43" / "# fail 0"

# 3a. Project-level install (this project only)
cp -r .opencode /path/to/your-project/

# 3b. — OR — global install (every opencode project on this machine)
mkdir -p ~/.config/opencode
cp -r .opencode/plugins ~/.config/opencode/plugins
cp .opencode/ctx-squid.jsonc ~/.config/opencode/ctx-squid.jsonc
```

### Option B — from the GitHub repo directly

```bash
git clone https://github.com/<your-account>/opencode-ctx-squid.git
cd opencode-ctx-squid
node --experimental-strip-types --test tests/store.test.ts
cp -r .opencode /path/to/your-project/          # project-level
# or
cp -r .opencode/plugins ~/.config/opencode/plugins   # global
```

Pulling updates later is then just `git pull` in the cloned repo followed
by re-copying `.opencode/` — there's no build artifact to regenerate,
since the plugin ships as plain TypeScript that opencode loads directly.

### After copying files, either install path

```bash
# Start opencode in the target project and confirm the plugin loaded —
# a startup error here (most commonly a TypeScript syntax error) means
# the plugin silently failed to load rather than partially working.
opencode
```

Then, inside an opencode session, ask the model to run `ctx_status`. A
response showing a block count and cap size confirms the plugin is active
(see "Verifying it's active" below for what to do if it isn't).

### Uninstalling

```bash
rm -rf .opencode/plugins/ctx-squid.ts .opencode/plugins/lib .opencode/ctx-squid-store .opencode/ctx-squid.jsonc
```

The cold store (`.opencode/ctx-squid-store/`) is safe to delete any time
— it's a cache, not a source of truth; opencode's own session data is
untouched by removing it.

## Config

Edit `.opencode/ctx-squid.jsonc`:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `capBytes` | `104857600` (100 MB) | Cold-store size cap, Squid `cache_dir` default |
| `dedupReadTools` | `["read", "grep"]` | Tools eligible for dedup + cold storage — only add tools that are genuinely side-effect-free to re-run |
| `writeTools` | `["write", "edit", "apply_patch"]` | Tools whose completion triggers staleness tagging |
| `tallyLogEnabled` | `true` | Per-call token tally, surfaced via `ctx_status` |
| `compressEnabled` | `true` | Master switch for the messages.transform compression layer |
| `compressTriggerRatio` | `0.5` | Fraction of the model's real `limit.context` that must be reached before any compression happens |
| `compressRecentTurns` | `4` | Most-recent N messages, always left verbatim |
| `compressLiteBandTurns` | `12` | Next N messages after the recent window: lite-only, no lossy caveman trimming |
| `forcedCompactionEnabled` | `false` | Enables the `ctx_compact_now` tool (real API cost — manual only) |
| `compactionHardeningEnabled` | `true` | Appends the structured-state-preservation note to opencode's native compaction prompt |

## Verifying it's active

Ask the model to run `ctx_status`. You should see a block count and a
this-session tally. If the cold store shows 0 blocks after several
read/grep calls, the plugin isn't loading — check opencode's startup log
for a plugin error (most commonly a TypeScript syntax error, which
prevents silent partial loading).

---

## Retention policy detail

Modeled directly on Squid's own defaults, not invented fresh:

- **Cap**: 100 MB, same number as Squid's `cache_dir` default — a
  deliberately conservative starting point, meant to be raised once real
  usage data justifies it. Applies to the physical layer (see below), not
  per-session.

  In tokens, using this repo's own `chars/4` estimate (the same
  heuristic `lib/estimate.ts`'s `estimateTokens` uses, so this is
  consistent with everything else here, not a separately-invented
  number — real tokenizers vary, this is an approximation):

  | Cap | Bytes | ~Tokens | ~× a 128K context window |
  |---|---|---|---|
  | 100 MB (default) | 104,857,600 | ~26.2M | ~205× |
  | 1 GB | 1,073,741,824 | ~268.4M | ~2,097× |
  | 10 GB | 10,737,418,240 | ~2.68B | ~20,972× |

  Important distinction, easy to misread: this is **stored content
  capacity** (the physical layer's total on-disk footprint across every
  session on this server), not context sent per API call — those are
  wildly different numbers by design. A 100 MB cap doesn't mean any
  single request could be 26M tokens; it means the cold store can hold
  roughly that much *recoverable history* across everything ctx-squid
  has cold-stored, in aggregate, before LRU eviction starts reclaiming
  space — while `compressTriggerRatio`/`compressRecentTurns` (see
  "Compression" above) govern what actually gets sent to the model per
  call, an entirely separate, much smaller budget gated on the model's
  real `limit.context`.
- **Eviction**: LRU by last-access time, orphan-first (`refCount === 0`
  content evicted before anything still pointed at). Squid's own default
  policy is plain LRU; GDSF/LFUDA-style frequency-aware alternatives were
  considered and deliberately not implemented, to keep the eviction path
  fully mechanical.
- **Object-size ceiling**: not yet implemented in code (open item — see
  below). Squid's own default (`maximum_object_size` = 4 MB) is for web
  objects and shouldn't be imported blindly for tool-output sizes; needs
  its own calibration.

### Two-tier store: content-addressed physical layer + per-session pointers

Real gap found running behind a shared multi-session server
(`opencode-model-eval`'s pattern: one server, one directory, many
sequential/concurrent eval sessions varying only provider/model) — the
original single-tier design implicitly assumed one user, one session,
never stated as an assumption until that came up. Plugin instances are
cached per `directory`, not per session (confirmed via opencode's own
`InstanceState`), so every session hitting one server shares one plugin
instance and, without this split, would have shared *and leaked into*
each other's dedup state and cold-stored content.

Split into two tiers as a result:

- **Physical layer** (`content/<sha256>.json`, `content-index.json`):
  content-addressed, refcounted, shared across every session on this
  server. Two sessions reading the identical file store it once, not
  twice — real storage efficiency, not a compromise.
- **Session layer** (`sessions/<sessionID>/index.json`): per-session
  pointer tables. A session's dedup-check and its `ctx_recall`/
  `ctx_search` visibility only ever consult its *own* pointers — never
  another session's, even when both point at the exact same physical
  bytes. This is the actual fix for the cross-session bleed: Session B's
  identical-but-unrelated read no longer gets falsely dedup-blocked
  against Session A's history, and B can't `ctx_recall` content it never
  itself produced.

Staleness moved from a physical-block property to a per-pointer one,
deliberately: the same physical bytes can be valid for one session's path
record and stale for another's — staleness is a session's opinion about
a path, not a fact about content.

### Survives new sessions and opencode's own `/compact` — by construction, not special-cased

Both tiers are disk state; compaction only ever touches conversation
*message history* within a session, never the filesystem. Nothing needs
to specifically protect this store from compaction — there's no code
path where compaction could reach it. Concretely:

- **New sessions**: a session's own pointer table starts empty (correct
  — it never made those calls itself), but the moment it reads something
  another session already cold-stored, the physical dedup applies
  immediately — no re-write, no wasted bytes, `put()` just links a new
  pointer to the existing physical blob.
- **Compaction**: a session's pointer table isn't part of what gets
  summarized or pruned, so it survives a `/compact` (native or
  `ctx_compact_now`-forced) completely untouched. What compaction *can*
  do is wipe the explicit `"call ctx_recall({id:...})"` text ctx-squid
  injected into a since-summarized turn — `ctx_search` is the intended
  rediscovery path for that case: it's scoped to the calling session's
  own (compaction-untouched) pointer table, so a session can always
  re-find its own prior blocks by tool name or path substring regardless
  of what got summarized away.

## Known open items

- No object-size ceiling yet (tool outputs of any size are cold-stored
  today; add a config cap once real output-size distribution is known).
- No `ctx_reindex` / index-compaction step yet — the inverted index here
  is small enough (one entry per block) that this hasn't been needed;
  revisit if the block count grows large enough for `ctx_search` itself
  to become slow.
- Dedup-*blocking* is scoped to `read`/`grep` only, deliberately
  conservative — do not add `bash`/`shell` or other tools with side
  effects to `dedupReadTools` without changing the short-circuit logic,
  re-running a shell command is not generally safe to skip based on
  identical arguments alone. Cold-*storing* is universal (every tool's
  output gets a recoverable block, see "Compaction hardening" above) —
  these are two separate things now, only the blocking half stays
  scoped.
- `experimental.chat.messages.transform`'s mutation-propagation is
  confirmed via third-party plugin evidence (DCP, superpowers), not via a
  live opencode run of *this* plugin — that's still the last real gap
  before calling the compression layer production-ready. Same caveat
  applies to `experimental.session.compacting`'s `output.context` field.
- `modelLimitBySession`/`modelRefBySession` are process-wide best-effort
  caches (`chat.params` doesn't fire on every possible call pattern),
  not precise per-session lookups in every edge case — imprecise if
  multiple sessions on different models run concurrently in one opencode
  process. `experimental.chat.messages.transform` itself no longer needs
  a fallback for this specifically — it derives the real, exact
  `sessionID` directly from `message.info.sessionID` on its own
  `output.messages` (confirmed real field, see `ctx-squid.ts` comments;
  same pattern a mature real plugin, Opencode-DCP, uses for the same
  problem).
- `lib/instructions.ts` (AGENTS.md snapshot/recovery) — superseded in
  concept by the memory-block layer below, not built as its own thing.
- Memory blocks (`ColdStore.getMemoryBlock`/`setMemoryBlock`/
  `listMemoryBlocks`/`replaceInMemoryBlock` in `lib/store.ts`): the
  **storage layer** is built — label-keyed, two real scopes (global
  `~/.config/opencode/ctx-squid-memory/`, project `<root>/memory/`),
  size limit and pinning (`readOnly`) both enforced mechanically on
  write, deterministic global-then-alphabetical ordering for prompt-cache
  friendliness. What's **not** built yet: the actual injection into
  context (sweeping blocks into `output.system` via
  `experimental.chat.system.transform`, and the tools to let a model read/
  write them) — gated on confirming that hook's mutations actually reach
  the model live (currently unresolved, see project memory).
- RTK command-aware filtering (`lib/rtk.ts` + `lib/rtk-filters/filters.json`,
  9 filters ported from OmniRoute's real filtering algorithm, MIT-licensed)
  is built and wired into the compression tier's lossy branch, ahead of
  `cavemanCompress`. Only matches shell/`command`-bearing tool calls
  against the specific filters; everything else in the lossy tier falls
  back to the `generic-output` filter. Real OmniRoute test fixtures reused
  as regression tests, not invented from scratch.
- Internal-agent guard: `chat.params`'s real `agent` field (confirmed via
  opencode's own source — native hidden agents literally named `title`/
  `compaction`/`summary`) is used to skip compression for those sessions
  specifically — compressing what a title-generator or the native
  compaction summarizer itself is reading would work against its own job.
  `experimental.session.compacting`'s hardening note deliberately does
  **not** get the same skip — that hook exists specifically to act during
  the compaction agent's own call.
- Compaction hardening now has a mechanical half, not just the prompt
  instruction: every tool's output is cold-stored regardless of
  `dedupReadTools` scope (see above), so `ctx_recall`/`ctx_search`
  recoverability never depends on whether a compaction summary actually
  preserved something — the raw data is already safe on disk either way.
- Dedup-block recovery is no longer a discretionary second step: the
  `tool.execute.before` throw now inlines the full previous result
  directly in the error message, rather than pointing at a separate
  `ctx_recall` call the model has to choose to make correctly.

## Credits

Several designs and algorithms in this repo were adapted from other
open-source projects rather than invented here — see `CREDITS.md` for
the full list: what was taken from where, under what license (one of
them is AGPL, which matters — no code from it was copied, only the
idea), and a pointer to the specific file each applies to.

## License

MIT
