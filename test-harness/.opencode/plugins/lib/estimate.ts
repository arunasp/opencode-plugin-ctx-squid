// Zero-dependency token estimate. Not a real tokenizer — a documented
// approximation (chars/4), same order-of-magnitude heuristic opencode's
// own core uses internally (Token.estimate). Good enough for threshold
// decisions; never presented as exact.
export function estimateTokens(value: string): number {
  return Math.ceil(value.length / 4)
}

export function hashArgs(args: unknown): string {
  const json = JSON.stringify(args ?? null)
  // Small, dependency-free hash (FNV-1a). Not cryptographic — only used
  // for dedup/lookup keys, not for tamper-evidence.
  let hash = 0x811c9dc5
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}
