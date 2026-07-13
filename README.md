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

## What this does NOT do (read before extending)

The original design for this project assumed a plugin could retroactively
replace already-executed tool output in the live conversation with a
placeholder — the "Layer 2 pointerization" step. **That is not currently
achievable via opencode's plugin API.** Confirmed via
[anomalyco/opencode#13574](https://github.com/anomalyco/opencode/issues/13574):
mutations to `output.output` inside a `tool.execute.after` hook are
silently ignored, because the code path that builds what the model
actually sees reads `result.content`, not `result.output` — the hook's
type signature exposes a field the runtime doesn't consult.

Practical consequence: this plugin **prevents new duplication** and
**offers an on-demand alternative** (`ctx_recall`/`ctx_search`) to
already-run calls, but it cannot reach back and shrink what's already
sitting in context. That job still belongs entirely to opencode's native
`/compact` and its pruning pass
(`packages/opencode/src/session/compaction.ts` — token-threshold pruning
with `PRUNE_PROTECT`/`PRUNE_MINIMUM`/tail-turn protection) and its separate
LLM-summarization compaction
(`packages/core/src/session/compaction.ts` — anchored-summary template).
Both continue to run unmodified alongside this plugin; nothing here
disables or replaces them.

If `#13574` is fixed upstream, the pointerization step becomes buildable
and should be added as a new hook implementation in `ctx-squid.ts` — the
cold store and ID scheme here are already shaped to support it (see
`lib/store.ts`).

Also not implemented: semantic/embedding search. `ctx_search` is a plain
keyword lookup over tool name and file path — an inverted index, not a
vector index. Deliberate: zero embedding cost, zero LLM cost for the
search step itself, at the cost of missing paraphrased queries.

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
│           └── estimate.ts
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
node --experimental-strip-types --test tests/store.test.ts
# expect: "# pass 7" / "# fail 0"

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
  usage data justifies it.
- **Eviction**: LRU by recall time, stale-first. Squid's own default
  policy is plain LRU ("the default policy, not only for Squid, but for
  most other caching products... popular because it's almost trivial to
  implement"); GDSF/LFUDA-style frequency-aware alternatives were
  considered and deliberately not implemented as the default, to keep the
  eviction path fully mechanical.
- **Object-size ceiling**: not yet implemented in code (open item — see
  below). Squid's own default (`maximum_object_size` = 4 MB) is for web
  objects and shouldn't be imported blindly for tool-output sizes; needs
  its own calibration.

## Known open items

- No object-size ceiling yet (tool outputs of any size are cold-stored
  today; add a config cap once real output-size distribution is known).
- No `ctx_reindex` / index-compaction step yet — the inverted index here
  is small enough (one entry per block) that this hasn't been needed;
  revisit if the block count grows large enough for `ctx_search` itself
  to become slow.
- Dedup is scoped to `read`/`grep` only, deliberately conservative. Do not
  add `bash` or other tools with side effects to `dedupReadTools` without
  changing the short-circuit logic — re-running a `bash` command is not
  generally safe to skip based on identical arguments alone.
- The `tool.execute.after` limitation (`#13574`) should be periodically
  re-checked against the opencode version in use; if fixed, Stage 2's
  originally-scoped Layer 2 pointerization becomes addable.

## License

MIT
