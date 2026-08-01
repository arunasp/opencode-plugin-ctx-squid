// Deterministic, zero-dependency text compression for content already
// sitting in context. No LLM involved — two mechanical tiers:
//
//   - lite: whitespace/formatting cleanup only, zero semantic change
//   - caveman: filler/phrase trimming on top of lite, fenced code blocks
//     protected from mutation
//
// Consolidated here from a standalone opencode-context-compress prototype
// so ctx-squid owns one compression implementation instead of two
// diverging ones. See ctx-squid.ts for how these combine with the cold
// store's recoverability guarantee to decide which tier applies where.

export function liteCompress(text: string): string {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim()
}

// Small built-in filler/phrase rule set — no external rule pack, no deps.
const CAVEMAN_RULES: Array<[RegExp, string]> = [
  [/\bI think that\b/gi, ""],
  [/\bI believe\b/gi, ""],
  [/\bplease\b/gi, ""],
  [/\bkindly\b/gi, ""],
  [/\bbasically\b/gi, ""],
  [/\bactually\b/gi, ""],
  [/\bjust to clarify,?\s*/gi, ""],
  [/\bin order to\b/gi, "to"],
  [/\bas a result of\b/gi, "because of"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bwould you mind\b/gi, ""],
  [/\bif you could possibly\b/gi, ""],
  [/\bat this point in time\b/gi, "now"],
  [/\bfor the purpose of\b/gi, "for"],
  [/\bwith regard to\b/gi, "about"],
  [/\bit is worth noting that\b/gi, ""],
  [/\bit should be noted that\b/gi, ""],
]

export function cavemanCompress(text: string): string {
  const blocks: string[] = []
  let masked = text.replace(/```[\s\S]*?```/g, (m) => {
    blocks.push(m)
    return `\u0000BLOCK${blocks.length - 1}\u0000`
  })
  for (const [re, rep] of CAVEMAN_RULES) masked = masked.replace(re, rep)
  masked = liteCompress(masked)
  return masked.replace(/\u0000BLOCK(\d+)\u0000/g, (_, i: string) => blocks[Number(i)] ?? "")
}

export function isJsonLike(text: string): boolean {
  const t = text.trim()
  if (!(t.startsWith("{") || t.startsWith("["))) return false
  try {
    JSON.parse(t)
    return true
  } catch {
    return false
  }
}

// Keep head + tail of long content, elide the noisy middle. Universal —
// applied regardless of cold-store recoverability, since bounded
// truncation loses less than it looks like and is the one operation
// every context-compression plugin in the ecosystem converges on (DCP,
// the original OmniRoute prototype).
export function truncateBlock(text: string, headLines = 40, tailLines = 40, triggerChars = 4000): string {
  if (text.length <= triggerChars) return text
  const lines = text.split("\n")
  if (lines.length <= headLines + tailLines) return text
  const head = lines.slice(0, headLines)
  const tail = lines.slice(-tailLines)
  const omitted = lines.length - headLines - tailLines
  return [...head, `... [${omitted} lines omitted by ctx-squid] ...`, ...tail].join("\n")
}
