# Terraform-based execution

Same image/container as `docker-compose.yml`, defined as Terraform
resources instead — `terraform apply`/`terraform destroy` in place of
`docker compose build`/`docker compose run --rm`/`docker compose down`.

## One real difference from Compose, worth understanding before using this

`docker compose run --rm -it` is a one-shot foreground process — start,
attach a terminal, run, remove, all in one command. Terraform doesn't
model that; a `docker_container` resource represents a **persistent**
piece of infrastructure that exists until you explicitly destroy it, the
same way a `docker_volume` or an AWS instance would. There's no Terraform
resource for "run this interactively once and clean up after."

So this config does the closest correct thing instead of pretending
otherwise: `entrypoint = ["sleep", "infinity"]` overrides opencode's
normal startup so the container stays alive without a terminal attached,
and the actual interactive `TESTPLAN.md` session happens via `docker exec
-it` against the container Terraform created — same pattern as
provisioning a dev box with Terraform and then SSHing into it to do the
actual work, rather than expecting `terraform apply` itself to hand you
an interactive shell.

## Workflow

```bash
cd docker/terraform
terraform init      # first time only, or after changing required_providers
terraform plan       # review what would be built/created
terraform apply      # builds the image, creates + starts the container
```

`terraform apply` output includes a `next_step` output with the exact
command:

```bash
terraform output -raw next_step   # prints: docker exec -it ctx-squid-test opencode
$(terraform output -raw next_step)
```

Run the `TESTPLAN.md` sequence inside that session as usual.

## Rebuilding after a plugin change

The `docker_image` resource's `triggers` block hashes the Dockerfile and
the plugin source files directly, so:

```bash
terraform plan
```

will show a diff (and `terraform apply` will rebuild) whenever
`ctx-squid.ts`, `store.ts`, `estimate.ts`, or `ctx-squid.jsonc` actually
change — not just because you ran `apply` again. Editing `src/` sample
files also triggers a rebuild only if you extend the `triggers` block to
hash them too; they're not currently tracked since they're static fixture
data for `TESTPLAN.md`, not part of the plugin itself.

## Auth

Three ways in, resolved in this order:

1. **`var.host_auth_dir` set explicitly** — use exactly that path, no
   detection.
2. **Auto-detected** — if `host_auth_dir` is left empty (the default),
   Terraform checks whether `~/.local/share/opencode/auth.json` already
   exists on this host (via `pathexpand` + `fileexists`, real Terraform
   builtins, not a shell trick) and mounts your **actual** opencode auth
   directory straight into the container if so. No re-authentication
   needed — this reuses whatever `/connect` already set up natively on
   this machine.
3. **Local fallback** — if neither of the above applies, falls back to
   the empty `../auth-data/` directory, same as before; `/connect` inside
   the container populates it from scratch on first use.

Check `terraform output resolved_auth_dir` after `apply` to see which one
actually got used — don't assume.

**Security tradeoff worth being explicit about:** mounting your real
`~/.local/share/opencode` shares *everything* stored there, not just a
narrowly-scoped test credential — any other provider auth living in that
same directory becomes accessible to whatever runs inside the container.
That's a broader blast radius than a single-purpose API key would be, in
exchange for not having to re-authenticate. If that trade doesn't sit
right for a given test run, three ways to narrow it:

- Set `host_auth_readonly = true` in `terraform.tfvars` — the container
  can read existing credentials but can't write anything back to your
  real auth store (no token-refresh persistence, but no risk of it
  mutating your host state either).
- Set `host_auth_dir` explicitly to a *copy* of your auth directory
  rather than the real one, so what's mounted is a throwaway snapshot.
- Set `host_auth_dir` explicitly to force the local fallback path
  regardless of what's detected on the host — e.g.
  `host_auth_dir = "${path.module}/../auth-data"` in `terraform.tfvars`
  skips auto-detection entirely, per the resolution order above.
- **Narrowest option**: extract just the one provider key actually needed
  into a separate minimal file, via `docker/scripts/extract-opencode-key.sh`:

  ```bash
  ./scripts/extract-opencode-key.sh              # lists provider keys in your real auth.json
  ./scripts/extract-opencode-key.sh opencode      # writes auth-data/auth.json with ONLY that key
  ```

  This runs entirely on the host, outside Terraform — the key's value
  never gets read into anything Terraform tracks. Narrower than mounting
  the whole real directory (excludes any other files opencode keeps
  there) *and* narrower than a symlink to the whole `auth.json` (excludes
  any other providers' keys inside that same file, if your real one holds
  more than one). After running it, `host_auth_dir` auto-resolves to the
  local fallback anyway since you haven't touched your real directory —
  no further config change needed.

  One caveat if opencode refreshes/rewrites this token during a session:
  the extracted copy won't pick up that refresh automatically — you'd
  need to re-run the extraction script after, since it's a point-in-time
  snapshot, not a live view of your real auth.json.

One thing this setup deliberately does *not* do: read `auth.json`'s
contents and inject a key via the `env` block. That would put the raw
secret into Terraform's state file in plaintext (a well-known Terraform
limitation — state stores all resource attribute values regardless of
the `sensitive` flag, which only affects CLI output). Mounting the
directory means the credential never passes through Terraform at all;
Terraform only ever handles a file *path*, never the key's actual value.


## Tearing down

```bash
terraform destroy
```

Removes the container. The built image and `../auth-data/`,
`../captures/` are untouched — same asymmetry as Compose's
`docker compose down` (container is disposable, the two mounted
directories aren't). To also remove the built image, `docker rmi
ctx-squid-test:latest` separately — Terraform's `docker_image` resource
tracks the image but `destroy` here only removes the container by
default unless you run `terraform destroy` against both resources, which
the plain command above already does (both are declared in `main.tf`, so
`destroy` removes both the container and, per the provider's own image
lifecycle, the image build record — the local Docker image itself may
still remain cached by the daemon; check `docker images` and `docker rmi`
manually if you want it fully gone).

## Relationship to docker-compose.yml

These are two independent paths to the same artifact, not layered on
each other — use whichever fits the moment: Compose for quick one-shot
runs (`docker compose run --rm -it`), Terraform if you want the
build/destroy cycle tracked as actual infrastructure state (`terraform
state list`, `terraform plan` diffing) rather than ad hoc CLI commands.
Both read the same `Dockerfile` and produce a comparable image; they
don't need to be run together.
