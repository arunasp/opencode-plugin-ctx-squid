# Running the ctx-squid test harness in Docker

Two layers, on purpose, matching the actual distinction:

1. **Static base** — `ghcr.io/anomalyco/opencode`, opencode's official
   image. Pulled, never modified.
2. **Custom build** — `docker/Dockerfile` extends that base and `COPY`s
   the harness (`.opencode/`, `src/`, `scripts/`, `TESTPLAN.md`,
   `capture.sh`) into `/workspace` at build time. This is what makes
   `docker compose build` produce a real, versioned artifact — the
   plugin under test is *part of the image*, not something injected at
   container-start via a bind mount. Running `docker compose run` twice
   without touching the host filesystem runs the exact same thing both
   times.

## Two ways to run it

### A. Verify the built artifact (default — `docker-compose.yml` alone)

```bash
cd docker
docker compose build
docker compose run --rm opencode
```

This runs whatever was `COPY`'d in at the last `build` — i.e. exactly
what's committed to the repo at build time, nothing live from the host.
Rebuild (`docker compose build`) after any change to `.opencode/`, `src/`,
or `TESTPLAN.md` for the container to pick it up.

### B. Live-edit iteration (`docker-compose.yml` + the dev override)

```bash
cd docker
docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm opencode
```

The dev override bind-mounts `.opencode/`, `src/`, `TESTPLAN.md`, and
`capture.sh` over the baked-in copies, so edits on the host show up
immediately without a rebuild — useful while actively changing the
plugin, but at that point you're testing host state again, not the built
image. Don't use this mode for a final pass you intend to treat as a
result; switch back to mode A for that.

### C. Scripted, multi-session (`server` + `client`)

Mirrors `opencode-model-eval`'s own `server`/`eval` split — an
`opencode serve` container, driven over HTTP by a script instead of an
attached interactive TUI. This is the only mode that can actually
exercise ctx-squid's multi-session isolation (see the two-tier store
rewrite in the main repo's `README.md`), since that requires two genuinely
independent sessions against one server process — an attached TUI is
always exactly one session.

```bash
cd docker
docker compose build
docker compose up -d server

# Pick a model — reuses the ported opencode-model-eval discovery logic:
node --experimental-strip-types ../scripts/select-model.ts
# -> prints e.g. deepseek/deepseek-v4-pro; split on the slash below.

OPENCODE_MODEL_PROVIDER=deepseek OPENCODE_MODEL_ID=deepseek-v4-pro \
  docker compose run --rm client

# Run it again (or concurrently, in another terminal) to get a second,
# independent session against the same server — this is the actual
# multi-session isolation test:
OPENCODE_MODEL_PROVIDER=deepseek OPENCODE_MODEL_ID=deepseek-v4-pro \
  docker compose run --rm client
```

Each `client` run creates its own session, sends the six-step
`TESTPLAN.md` sequence (`scripts/testplan-prompts.json`) as separate
messages, and prints the responses plus its session ID at the end — pass
a different `--prompts` file to `scripts/run-session.ts` (edit the
compose service's `command:` or invoke it directly) for a different
sequence, e.g. one designed specifically to probe cross-session isolation
(read the same file from two sessions, confirm each session's own
`ctx_status`/`ctx_search` only shows its own pointers).

`server`'s healthcheck (`wget` against `/session`) was not independently
verified against this image's actual contents — if it's missing `wget`,
swap the healthcheck command for whatever the image has; the check
itself (hit `/session` on port 4096) is what matters.

Not yet run against a real docker daemon or a real opencode server in
the environment this was built in — typechecked and reviewed against the
real published `@opencode-ai/sdk` type definitions for the request/
response shapes, not live-tested end to end.

## Testing without real credentials

`docker/opencode.test.json` + `docker/auth.json.mock-example` are a
synthetic config/auth pair — schema-verified against opencode's real,
currently-active config code (`ConfigV1.Info`) and real auth code
(`packages/opencode/src/auth/index.ts`'s `Api` type), not guessed. Two
custom providers, mirroring the real shape in Axiom's actual global
config exactly: `mock-local` (no auth needed, like real `local/ollama`)
and `mock-cloud` (auth-required, like real `nvidia-ds4pro`) — so code
paths for both get exercised without any real credentials anywhere.

Real cloud providers/models (`opencode/*`, `openrouter/*`, etc.) are
deliberately NOT declared here — those are fetched live from
`https://models.opencode.ai` and cached under `~/.cache/opencode/models.json`
(confirmed via `packages/core/src/models-dev.ts`), not something you
hand-author into a config file. `provider` blocks — real or this
synthetic one — are only ever for custom/override providers.

```bash
cp docker/auth.json.mock-example docker/auth-data/auth.json
OPENCODE_TEST_CONFIG=./opencode.test.json docker compose run --rm opencode
```

Note: `mock-cloud`/`mock-local` point at `http://mock:8081/v1`, which
doesn't exist yet — nothing currently serves that endpoint, so a real
request against either model will fail to connect. This is real,
schema-correct configuration/auth plumbing to build and test against
(select-model.ts, run-session.ts, opencode's own config loading), not
yet a working mock model server — that would be the natural next piece
if actually running a full session against a fake model is needed, not
built this pass.

## What's mounted at runtime either way, and why

- `../captures` → `/workspace/captures` — the one thing that must survive
  the container being destroyed. `capture.sh` writes here; without this
  mount, captures vanish on `docker compose down` along with everything
  else ephemeral in the container.
- `./auth-data` → `/root/.local/share/opencode` — opencode's auth storage
  location on Linux (matches `~/.local/share/opencode/auth.json`,
  confirmed on your host during the earlier `big-pickle` investigation —
  but that was your native install, not this image specifically; treat
  as unverified until your first run. If `/connect` doesn't persist
  credentials across a restart, check
  `docker compose run --rm opencode sh -c "whoami && echo \$HOME"` to see
  the container's actual user/home and adjust the mount path if needed).

Everything else — the plugin's own runtime cold store
(`.opencode/ctx-squid-store/`) — is intentionally *not* mounted. It lives
and dies with the container, which is a feature here: every `docker
compose run` in mode A starts from a genuinely clean cold store, matching
the "one fresh session" premise `TESTPLAN.md` is built around.

## First run

```bash
cd docker
docker compose build
docker compose run --rm opencode
```

Inside the container, if `auth-data/` was empty, authenticate once via
`/connect` (same flow as a native install). This persists to the mounted
`auth-data/` volume, so you won't need to repeat it on later runs.

If you'd rather not go through `/connect` and already have an API key,
copy `.env.example` to `.env` and set `OPENCODE_API_KEY` there instead —
`.env` is gitignored, never committed.

## Running the actual test

Once authenticated, run the six-step sequence from `../TESTPLAN.md`
inside the container, with `/workspace` as the working directory (it
already is, by default).

## After the run

```bash
cd ..
./capture.sh
```

Since `captures/` is bind-mounted, this works identically whether you ran
mode A or B — nothing to copy out of the container manually.

## Tearing down

```bash
docker compose down
```

Removes the container. `auth-data/` and the harness itself are untouched.
The image (`ctx-squid-test:latest`) also stays around locally until you
explicitly `docker rmi` it or `docker compose build` again after a
harness change.

## If you'd rather not use Compose

```bash
docker build -t ctx-squid-test -f Dockerfile ..
docker run -it --rm \
  -v "$(pwd)/../captures:/workspace/captures" \
  -v "$(pwd)/auth-data:/root/.local/share/opencode" \
  ctx-squid-test
```

