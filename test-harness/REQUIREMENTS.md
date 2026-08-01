# Requirements

Verified against actual repo content (shebangs, Dockerfile base image,
`terraform/versions.tf`, real flag/version research), not assumed. Run
`bash scripts/check-requirements.sh` (or `make check-deps`) to check
your own machine against this list automatically. Pattern follows
`opencode-model-eval`'s own `REQUIREMENTS.md` — adapted to this
harness's actual (much smaller) dependency set, not copied.

## Always required (host machine)

| Dependency | Why | Notes |
|---|---|---|
| **Node.js >= 22.6.0** | `select-model.ts`/`run-session.ts`/the tests all run via `node --experimental-strip-types`, which needs 22.6.0+ (confirmed: introduced in that release; Node 23.6+ runs `.ts` directly without the flag at all, but the flag itself stays valid there too, so `--experimental-strip-types` is the safe form across the whole 22.6+ range) | No `tsc` build step, no `ts-node` — deliberately native |
| **Docker Engine + Docker Compose** | Every mode in `docker/README-DOCKER.md` runs in containers | Only needed for the Docker modes — `node --experimental-strip-types scripts/select-model.ts` etc. can be run bare on the host if `opencode` itself is installed natively |

## Required for the scripted server+client mode (docker/README-DOCKER.md, mode C)

| Dependency | Why | Notes |
|---|---|---|
| `wget` inside the `server` image | Compose healthcheck | NOT independently verified against `ghcr.io/anomalyco/opencode`'s actual contents — this sandbox's network allowlist doesn't reach `ghcr.io` to inspect it. If missing, swap the healthcheck command; the check itself (hit `/session` on port 4096) is what matters |

## Required for the Terraform path

| Dependency | Why |
|---|---|
| **Terraform** | `docker/terraform/*.tf` |
| `kreuzwerker/docker` provider | Manages the image/container declaratively |

Exact version constraints not pinned in `versions.tf` as of this writing
— unlike `opencode-model-eval`'s own `>= 1.1.5` pin, worth adding once a
specific minimum is actually confirmed against a real `terraform init`
run, not assumed to match model-eval's own number.

## Required for real live testing (not building/typechecking)

| Dependency | Why |
|---|---|
| A real opencode-reachable model (cloud API key, or local Ollama) | Nothing in this harness can complete a real session without one — `select-model.ts` picks *which* model, it doesn't provide credentials |
| `OPENCODE_API_KEY` (`docker/.env`) or a populated `docker/auth-data/` | Either path authenticates the container-run opencode the same way a native install would |

## What's explicitly NOT required

No Python anywhere in this harness (unlike `opencode-model-eval`, which
uses it extensively) — `select-model.ts` and `run-session.ts` are direct
TypeScript ports specifically so this stays true, per this repo's
established TS-only convention (`CODEGEN.md`).
