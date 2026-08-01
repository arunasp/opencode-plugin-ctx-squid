import { test } from "node:test"
import assert from "node:assert/strict"
import { liteCompress, cavemanCompress, isJsonLike, truncateBlock } from "../.opencode/plugins/lib/compress.ts"

test("liteCompress collapses whitespace without touching words", () => {
  const out = liteCompress("hello   world\n\n\n\nfoo\t\t\tbar   \n")
  assert.equal(out, "hello world\n\nfoo bar")
})

test("cavemanCompress strips filler phrases", () => {
  const out = cavemanCompress("I think that this is basically fine, please just do it kindly.")
  assert.ok(!/basically/i.test(out))
  assert.ok(!/please/i.test(out))
  assert.ok(!/kindly/i.test(out))
  assert.ok(/this is fine/i.test(out))
})

test("cavemanCompress leaves fenced code blocks byte-for-byte untouched", () => {
  const code = "```js\nplease.basically.kindly()\n```"
  const text = `I think that you should run this:\n\n${code}\n\nkindly check it.`
  const out = cavemanCompress(text)
  assert.ok(out.includes(code), "fenced block must survive verbatim")
})

test("isJsonLike detects real JSON, rejects prose that merely starts with a brace-like char", () => {
  assert.equal(isJsonLike('{"a": 1}'), true)
  assert.equal(isJsonLike("[1, 2, 3]"), true)
  assert.equal(isJsonLike("{ this is not json"), false)
  assert.equal(isJsonLike("plain text"), false)
})

test("truncateBlock leaves short content untouched", () => {
  const short = "line\n".repeat(10)
  assert.equal(truncateBlock(short), short)
})

test("truncateBlock keeps head+tail and reports an accurate omitted count", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `line-${i}`)
  const text = lines.join("\n")
  const out = truncateBlock(text, 10, 10, 100)
  const outLines = out.split("\n")
  assert.equal(outLines[0], "line-0")
  assert.equal(outLines[9], "line-9")
  assert.equal(outLines.at(-1), "line-199")
  assert.equal(outLines.at(-10), "line-190")
  assert.ok(out.includes("[180 lines omitted by ctx-squid]"))
})
