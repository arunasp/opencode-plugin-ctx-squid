# Build context is the harness root (..), not this docker/ directory —
# see docker-compose.yml's `build.context: ..`. That's what lets the
# COPY lines below reach .opencode/, src/, etc.
FROM ghcr.io/anomalyco/opencode

WORKDIR /workspace

# Baked in at build time — this is the actual "custom build" layer.
# Deliberately NOT bind-mounted over at runtime (see docker-compose.yml):
# the point of this Dockerfile is that the plugin under test is part of
# the image itself, so `docker compose run` always runs the exact
# committed state of the harness, not whatever happens to be on the host
# filesystem at the moment.
COPY .opencode/ .opencode/
COPY src/ src/
COPY scripts/ scripts/
COPY TESTPLAN.md capture.sh ./

# capture.sh needs to be executable inside the image too — tar preserves
# the host's exec bit through COPY, but this is a cheap, explicit
# guarantee rather than relying on that silently continuing to be true.
RUN chmod +x capture.sh
