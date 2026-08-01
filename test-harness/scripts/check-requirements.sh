#!/usr/bin/env bash
# Checks the host machine against REQUIREMENTS.md. Read-only -- never
# installs anything itself, just reports what's present/missing/wrong
# version. Ported from opencode-model-eval's own
# scripts/check-requirements.sh (same check_bin/section/ok/warn/bad
# pattern), rescoped to this harness's actual (much smaller) real
# dependency set -- no Python/jq/tmux checks here, since none of those
# apply to this repo.
#
# Usage:
#   bash scripts/check-requirements.sh              # always-required
#   bash scripts/check-requirements.sh --terraform   # also check the Terraform path
set -euo pipefail

WANT_TERRAFORM=false
for arg in "$@"; do
  case "${arg}" in
    --terraform) WANT_TERRAFORM=true ;;
    *) echo "unknown argument: ${arg} (expected --terraform)" >&2; exit 1 ;;
  esac
done

FAILED=0
ok()   { printf '  [ok]   %s\n' "$1"; }
warn() { printf '  [warn] %s\n' "$1"; }
bad()  { printf '  [FAIL] %s\n' "$1"; FAILED=1; }
section() { printf '\n%s\n' "$1"; }

check_bin() {
  # check_bin <name> <label> <hard|soft>
  local name="$1" label="$2" severity="$3"
  if command -v "${name}" >/dev/null 2>&1; then
    ok "${label} found ($(command -v "${name}"))"
  elif [ "${severity}" = "hard" ]; then
    bad "${label} NOT found on PATH -- required, see REQUIREMENTS.md"
  else
    warn "${label} not found on PATH -- optional, see REQUIREMENTS.md"
  fi
}

section "Always required"

if command -v node >/dev/null 2>&1; then
  NODE_VERSION="$(node --version | sed 's/^v//')"
  NODE_MAJOR="$(echo "${NODE_VERSION}" | cut -d. -f1)"
  NODE_MINOR="$(echo "${NODE_VERSION}" | cut -d. -f2)"
  # >= 22.6.0 -- confirmed real minimum for --experimental-strip-types,
  # see REQUIREMENTS.md. Simple major.minor comparison; a "22.6.0" vs
  # "22.10.0" patch-level distinction doesn't matter since the flag
  # landed at 22.6.0 exactly and nothing since removed it.
  if [ "${NODE_MAJOR}" -gt 22 ] || { [ "${NODE_MAJOR}" -eq 22 ] && [ "${NODE_MINOR}" -ge 6 ]; }; then
    ok "node ${NODE_VERSION} found (>= 22.6.0 required for --experimental-strip-types)"
  else
    bad "node ${NODE_VERSION} found, but < 22.6.0 -- select-model.ts/run-session.ts/tests all need --experimental-strip-types"
  fi
else
  bad "node not found on PATH -- required"
fi

section "Docker path (docker/README-DOCKER.md)"
check_bin docker "Docker" hard
if command -v docker >/dev/null 2>&1 && ! docker info >/dev/null 2>&1; then
  bad "Docker daemon not reachable (is it running? do you have permission?)"
fi
if command -v "docker-compose" >/dev/null 2>&1; then
  ok "docker-compose (legacy standalone CLI) found: $(docker-compose --version 2>&1)"
elif docker compose version >/dev/null 2>&1; then
  ok "docker compose (v2 plugin) found: $(docker compose version 2>&1)"
else
  bad "neither 'docker-compose' nor 'docker compose' found -- one is required"
fi
warn "wget's presence INSIDE the server image (needed for the server service's healthcheck) is not checked here -- that's a container-contents question, not a host-PATH one. See docker/README-DOCKER.md if the server never reports healthy."

if [ "${WANT_TERRAFORM}" = "true" ]; then
  section "Terraform path"
  check_bin terraform "terraform" hard
  if command -v terraform >/dev/null 2>&1; then
    TF_VERSION="$(terraform version -json 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{try{console.log(JSON.parse(d).terraform_version)}catch{console.log("unknown")}})' 2>/dev/null || echo "unknown")"
    ok "terraform version: ${TF_VERSION} (no minimum pinned in versions.tf yet -- see REQUIREMENTS.md)"
  fi
fi

echo ""
if [ "${FAILED}" -eq 0 ]; then
  echo "All checked requirements satisfied."
else
  echo "One or more requirements FAILED -- see REQUIREMENTS.md for details." >&2
fi
exit "${FAILED}"
