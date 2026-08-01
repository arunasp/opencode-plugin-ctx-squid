// This file is deliberately read, then edited, then read again during the
// test plan — exercises ctx-squid's staleness tagging (a write/edit on
// this path must flag any cold block recorded against it as stale, so a
// second read is NOT short-circuited by the dedup path after the edit).

export const config = {
  pruneProtectTokens: 40000,
  pruneMinimumTokens: 20000,
  tailTurns: 2,
}
