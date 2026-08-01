#!/usr/bin/env node
// run-session.ts — scriptable client for the harness's TESTPLAN.md
// sequence, driven over HTTP against an already-running `opencode serve`
// (the `server` compose service) rather than requiring a human to type
// each prompt into an attached interactive TUI.
//
// Real motivation, not a nice-to-have: exercising ctx-squid's
// multi-session isolation (see the two-tier store rewrite) requires
// actually running two independent sessions against the SAME server
// process — a single attached interactive TUI session can't do that on
// its own. This script can be invoked twice, concurrently or in
// sequence, each creating its own session against the shared server.
//
// Deliberately zero-dependency (plain fetch, matching select-model.ts's
// own convention) rather than importing @opencode-ai/sdk — whether that
// package is resolvable from this container's /workspace/scripts/ isn't
// verified (this Dockerfile doesn't run its own npm install), and the
// REST contract underneath the SDK is simple enough to hit directly.
// Request/response shapes below are taken from the real published SDK's
// own generated types (SessionCreateData/SessionPromptData/
// SessionPromptResponses), not guessed.
//
// Usage:
//   node --experimental-strip-types scripts/run-session.ts \
//     --server http://localhost:4096 \
//     --provider deepseek --model deepseek-v4-pro \
//     --prompts prompts.json

import { readFileSync } from "node:fs"

function parseArgs(argv: string[]) {
  const args = {
    server: "http://localhost:4096",
    provider: undefined as string | undefined,
    model: undefined as string | undefined,
    promptsFile: undefined as string | undefined,
    title: "ctx-squid test-harness run",
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--server") args.server = argv[++i]
    else if (a === "--provider") args.provider = argv[++i]
    else if (a === "--model") args.model = argv[++i]
    else if (a === "--prompts") args.promptsFile = argv[++i]
    else if (a === "--title") args.title = argv[++i]
  }
  return args
}

type Part = { type: string; text?: string }
type PromptResponse = { info: unknown; parts: Part[] }

function extractText(response: PromptResponse): string {
  return response.parts
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`${url} -> HTTP ${res.status}: ${text}`)
  }
  return text ? (JSON.parse(text) as T) : (undefined as T)
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  if (!args.promptsFile) {
    console.error("ERROR: --prompts <file.json> is required")
    return 1
  }
  if (!args.provider || !args.model) {
    console.error("ERROR: --provider and --model are both required")
    return 1
  }

  const prompts: string[] = JSON.parse(readFileSync(args.promptsFile, "utf8"))
  if (!Array.isArray(prompts) || prompts.length === 0) {
    console.error(`ERROR: ${args.promptsFile} must be a non-empty JSON array of strings`)
    return 1
  }

  const base = args.server.replace(/\/+$/, "")

  const session = await postJson<{ id: string }>(`${base}/session`, { title: args.title })
  console.log(`session created: ${session.id}`)

  for (const [i, prompt] of prompts.entries()) {
    console.log(`\n--- step ${i + 1}/${prompts.length} ---`)
    console.log(`> ${prompt}`)
    const result = await postJson<PromptResponse>(`${base}/session/${session.id}/message`, {
      model: { providerID: args.provider, modelID: args.model },
      parts: [{ type: "text", text: prompt }],
    })
    console.log(extractText(result))
  }

  console.log(`\nDone. Session ID for capture.sh / manual follow-up: ${session.id}`)
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("ERROR:", err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
