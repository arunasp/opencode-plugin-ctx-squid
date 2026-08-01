# Running the ctx-squid test harness in Docker

# Running the ctx-squid test harness in Docker

Two layers, on purpose, matching the actual distinction:

1. **Static base** — `ghcr.io/anomalyco/opencode`, opencode's official
   image. Pulled, never modified.
2. **Custom build** — `docker/Dockerfile` extends that base and `COPY`s
   the harness (`.opencode/`, `src/`, `TESTPLAN.md`, `capture.sh`) into
   `/workspace` at build time. This is what makes `docker compose build`
   produce a real, versioned artifact — the plugin under test is *part
   of the image*, not something injected at container-start via a bind
   mount. Running `docker compose run` twice without touching the host
   filesystem runs the exact same thing both times.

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

