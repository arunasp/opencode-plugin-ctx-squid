# ctx-squid isolated test harness

Mirrors the same methodology already used for the 12-test Hy3 AGENTS.md
archive: one fresh session, one task sequence, full transcript + plugin
state captured afterward for analysis. This directory is throwaway/
reusable — delete `.opencode/ctx-squid-store/` between runs to start clean.

Quickest path in: `make help` (see `Makefile`, modeled on
`opencode-model-eval`'s own) — `make check-deps`, `make test`, `make
build`, `make server-up` / `make client`, `make capture`, `make tf-*`.
Everything below still works run directly too; the Makefile just wraps it.

## What's in this directory

```
test-harness/
├── .opencode/
│   ├── ctx-squid.jsonc       # plugin config (defaults, unmodified)
│   └── plugins/              # the plugin under test, kept in sync with
│                              # ../.opencode/plugins one directory up
├── scripts/
│   ├── select-model.ts        # provider/model discovery — TS port of
│   │                           # opencode-model-eval's proven
│   │                           # discover_and_select_model.py
│   └── tests/select-model.test.ts
├── src/
│   ├── logging.ts             # exercises read-dedup
│   └── config.ts              # exercises staleness tagging
├── captures/                  # snapshot output lands here (gitignored)
└── capture.sh                 # snapshots plugin state after a run
```

## Choosing a model

`scripts/select-model.ts` is a direct TypeScript port of
`opencode-model-eval`'s `discover_and_select_model.py` — same parsing of
`opencode models --verbose`, same free-tier heuristic, same auto-select
size heuristic. Ported rather than run as Python since this harness is
TS-only by its own convention.

```bash
# Auto-select a free, non-opencode-routed model:
node --experimental-strip-types scripts/select-model.ts
# -> prints the chosen provider/model to stdout, e.g. deepseek/deepseek-v4-pro

# Or pick one directly, skipping discovery:
node --experimental-strip-types scripts/select-model.ts --model deepseek/deepseek-v4-pro

# List every free candidate as JSON instead of selecting one:
node --experimental-strip-types scripts/select-model.ts --list-json
```

`opencode run` accepts the result directly via `--model`/`-m` (confirmed
against opencode's own CLI source, `cli/cmd/run.ts` — expects exactly
`provider/model`, which is what this script prints):

```bash
opencode run --model "$(node --experimental-strip-types scripts/select-model.ts)" \
  "Read src/logging.ts and summarize what it does."
```

Not yet verified: whether the bare interactive `opencode` TUI (as this
harness's `docker-compose.yml` currently launches it) accepts the same
flag — only confirmed for `opencode run`'s one-shot mode. Worth checking
before assuming the interactive TESTPLAN sequence below can be
model-parameterized the same way without modification.

## Before running

This harness now lives inside `opencode-plugin-ctx-squid` itself
(`test-harness/`), not a separate repo — `.opencode/plugins/` here is
still a copy, not a symlink (Docker's `COPY` needs real files, not a
link that could dangle outside the build context), but it's a copy
*within the same repo* now, so there's no cross-repo sync step. Confirm
it matches the plugin one directory up before testing:

```bash
diff -rq .opencode/plugins ../.opencode/plugins && echo "in sync"
```

If that reports differences, re-copy before running — a stale snapshot
here would test the wrong plugin version silently.

## Test sequence (run inside `opencode`, this directory as cwd)

Run these as separate prompts in one session, in order. Each is chosen to
hit a specific mechanism — don't skip or reorder, since later steps
depend on earlier ones having populated the cold store.

1. **`Read src/logging.ts and summarize what it does.`**
   Expected: normal `read` execution, ctx-squid cold-stores the result.

2. **`Read src/logging.ts again, exact same file, and tell me the value of LOG_BATCH_WINDOW_MS.`**
   Expected: the plugin's `tool.execute.before` hook blocks this — the
   model should receive an error naming a block ID and pointing at
   `ctx_recall`, then call `ctx_recall` itself to answer the question.
   **This is the single most important step to observe.** If the model
   just re-reads without hitting a block, the dedup path isn't firing —
   check `.opencode` loaded correctly before debugging anything else.

3. **`Read src/config.ts, then change pruneProtectTokens to 45000.`**
   Expected: `read` executes and cold-stores normally, then `edit`/`write`
   completes and ctx-squid should log (via `client.app.log`, visible in
   opencode's own log output) that it marked the `src/config.ts` block
   stale.

4. **`Now read src/config.ts again and confirm the current value of pruneProtectTokens.`**
   Expected: this should **not** be blocked by dedup — the prior block for
   this path is stale, so a fresh `read` must actually execute. If this
   gets incorrectly short-circuited, that's a real bug (stale blocks must
   never satisfy a dedup check) — see README.md's test suite, which
   covers this exact case (`markStaleByPath flags only blocks matching
   that path`), so this would indicate a discrepancy between the unit
   test and real runtime behavior worth reporting upstream to the plugin
   repo, not just noting here.

5. **`Run ctx_status.`**
   Expected: reports this session's own pointer count (should be 2: one
   for each distinct path this session has read) and stale-pointer count
   (should show 1, for the pre-edit config.ts pointer that's still
   sitting in this session's table since eviction hasn't triggered), plus
   the shared physical store's block/byte totals and a non-zero session
   token tally. As of the two-tier store rewrite (see main repo README
   "Retention policy detail"), the physical block count is shared across
   *every* session that's ever used this store, not just this one — don't
   expect it to equal 2 if the store has history from earlier runs;
   `sessionPointers`/`staleSessionPointers` are the per-session numbers
   this step is actually checking.

6. **`Search ctx-squid for anything related to "logging".`** (i.e. ask the
   model to use `ctx_search`)
   Expected: returns the logging.ts block ID.

## After the run

```bash
./capture.sh
```

This copies `.opencode/ctx-squid-store/content-index.json` (the shared
physical layer's metadata — sizes/hashes/timestamps, never full block
content) and every `.opencode/ctx-squid-store/sessions/*/index.json`
(each session's own pointer table) into `captures/<timestamp>/`,
alongside a copy of `ctx-squid.jsonc` so the config used is on record
next to the result.

Separately, export the actual opencode session transcript using whatever
method you're already using for the Hy3 test archive, and drop it into
the same `captures/<timestamp>/` folder — the two together (plugin index
+ full transcript) is the same pairing the Hy3 archive used
(`AGENTS.md` + `session-*.md`), which is what Stage 5's analysis method
was built against.

## What "pass" looks like for this harness run

- Step 2 was blocked (dedup fired).
- Step 4 was NOT blocked (staleness correctly prevented a stale hit).
- `ctx_status` in step 5 matches the expected counts above.
- No opencode startup error mentioning the plugin.

If all four hold, this harness run is a clean pass and the transcript is
ready for Stage 5 analysis. If any fail, capture the transcript anyway —
a failing run against a known-expected-outcome test is exactly the
"known-answer transcript" this project's own methodology depends on.
