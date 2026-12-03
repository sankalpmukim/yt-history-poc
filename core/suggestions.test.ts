import test from "node:test"
import assert from "node:assert/strict"
import { MemoryKV } from "./storage"
import { ensureInitialized, applySyncResult } from "./ledger"
import { setVideoCategory, bulkAssign } from "./assign"
import { defaultAiConfig, type Fetcher } from "./ai"
import {
  approveSuggestions,
  closeSuggestions,
  dismissSuggestions,
  readAiState,
  readSuggestions,
  reviewQueue,
  reviewTally,
  runSuggestions,
  MAX_MISSES
} from "./suggestions"
import { KEYS, type AiConfig } from "./types"
import { readCategories, readSubcategories, readVideos } from "./storage"
import { validTargetIds } from "./taxonomy"
import { aggregateRange } from "./aggregate"
import type { HistorySection } from "../utils/history-types"

const NOW = new Date(2026, 10, 2, 12, 0, 0)
const now = () => NOW

function section(dayLabel: string, ...videoIds: string[]): HistorySection {
  return {
    dayLabel,
    items: videoIds.map((videoId) => ({
      videoId,
      title: `Ordinary video ${videoId}`,
      channel: "Some channel",
      url: `https://www.youtube.com/watch?v=${videoId}`,
      watchState: "",
      durationSec: 600
    }))
  }
}

const config: AiConfig = { ...defaultAiConfig(), enabled: true, provider: "ollama", baseUrl: "http://localhost:11434", model: "llama3.2:3b" }

/** A fake Ollama: files every video under `pick(…)`'s code ("none" = no fit, null = no answer). */
function fakeOllama(pick: (videoCode: string, targetCodes: Map<string, string>, line: string) => string | null) {
  const prompts: string[] = []
  const fetcher: Fetcher = async (_url, init) => {
    const body = JSON.parse(init.body!)
    const user: string = body.messages[1].content
    prompts.push(user)
    const targetCodes = new Map<string, string>()
    for (const m of user.matchAll(/^(c\d+) = (.+)$/gm)) targetCodes.set(m[2], m[1])
    const videos = [...user.matchAll(/^(v\d+): (.*)$/gm)].map((m) => [m[1], m[2]])
    const suggestions = videos
      .map(([v, line]) => ({ v, c: pick(v, targetCodes, line) }))
      .filter((x) => x.c !== null)
      .map(({ v, c }) => ({ video: v, category: c, confidence: "high", reason: "looks like it" }))
    return { ok: true, status: 200, text: async () => JSON.stringify({ message: { content: JSON.stringify({ suggestions }) } }) }
  }
  return { fetcher, prompts }
}

async function setup(...ids: string[]) {
  const kv = new MemoryKV()
  await ensureInitialized(kv, NOW)
  await applySyncResult(kv, { sections: [section("Today", ...ids)], now: NOW })
  return kv
}

test("a run stores pending suggestions without categorizing anything", async () => {
  const kv = await setup("a", "b", "c")
  const { fetcher } = fakeOllama((_v, codes, line) => (line.includes("video c") ? "none" : codes.get("Practical how-tos › Coding")!))
  const result = await runSuggestions(kv, { config, fetcher, now, trigger: "manual", batchSize: 2 })
  assert.equal(result.ok, true)
  assert.equal(result.suggested, 3)
  assert.equal(result.noFit, 1)

  const suggestions = await readSuggestions(kv)
  assert.equal(Object.keys(suggestions).length, 3)
  assert.ok(Object.values(suggestions).every((s) => s.status === "pending" && s.model === "llama3.2:3b"))

  // the middle state: still uncategorized everywhere that counts
  const videos = await readVideos(kv)
  for (const v of Object.values(videos)) {
    assert.equal(v.categoryOverride, null)
    assert.equal(v.autoCategoryId, null)
  }
  const shards = (await kv.get(KEYS.videos)) as any
  assert.ok(shards)
  const state = await readAiState(kv)
  assert.equal(state.running, false)
  assert.equal(state.done, 3)
  assert.match(state.lastMessage, /2 suggestions ready to review, 1 video with no good fit/)

  // a second run has nothing left to ask about
  const again = await runSuggestions(kv, { config, fetcher, now, trigger: "sync" })
  assert.equal(again.suggested, 0)
})

test("approve turns a suggestion into a manual category; dismiss leaves it uncategorized for good", async () => {
  const kv = await setup("a", "b", "c")
  const { fetcher } = fakeOllama((_v, codes) => codes.get("Practical how-tos › Coding")!)
  await runSuggestions(kv, { config, fetcher, now, trigger: "manual" })

  assert.equal(await approveSuggestions(kv, ["a"], NOW), 1)
  assert.equal(await approveSuggestions(kv, ["a"], NOW), 0) // already reviewed
  assert.equal(await dismissSuggestions(kv, ["b"], NOW), 1)

  const videos = await readVideos(kv)
  assert.equal(videos.a.categoryOverride, "practical-coding")
  assert.equal(videos.b.categoryOverride, null)
  const s = await readSuggestions(kv)
  assert.equal(s.a.status, "accepted")
  assert.equal(s.b.status, "dismissed")
  assert.equal(s.c.status, "pending")
  assert.deepEqual(reviewTally(s), { accepted: 1, changed: 0, dismissed: 1 })

  // only approved time counts as categorized
  const [categories, subcategories] = await Promise.all([readCategories(kv), readSubcategories(kv)])
  const shards = Object.entries(await kv.getKeys()).length
  assert.ok(shards > 0)
  const events = Object.values((await kv.get("yl.v2.events.2026-11")) as Record<string, any>)
  const agg = aggregateRange({ videos, events, categories, subcategories, from: null })
  assert.deepEqual(agg.rows.map((r) => r.categoryId).sort(), [null, null, "practical"].sort())

  // dismissed videos are never asked about again
  const second = fakeOllama((_v, codes) => codes.get("Brain rot")!)
  const result = await runSuggestions(kv, { config, fetcher: second.fetcher, now, trigger: "manual" })
  assert.equal(result.suggested, 0)
})

test("a manual pick settles the pending suggestion as accepted or changed", async () => {
  const kv = await setup("a", "b", "c")
  const { fetcher } = fakeOllama((_v, codes) => codes.get("News & updates")!)
  await runSuggestions(kv, { config, fetcher, now, trigger: "manual" })

  await setVideoCategory(kv, "a", "news", NOW)
  await setVideoCategory(kv, "b", "fun", NOW)
  await bulkAssign(kv, ["c"], null, NOW) // clearing settles nothing
  const s = await readSuggestions(kv)
  assert.equal(s.a.status, "accepted")
  assert.equal(s.b.status, "changed")
  assert.equal(s.c.status, "pending")
  await closeSuggestions(kv, ["c"], "news", NOW)
  assert.equal((await readSuggestions(kv)).c.status, "accepted")
})

test("reviewQueue hides decided videos and stale targets; stale ones are asked again", async () => {
  const kv = await setup("a", "b")
  const { fetcher } = fakeOllama((_v, codes, line) => (line.includes("video a") ? codes.get("Brain rot › Drama")! : codes.get("News & updates")!))
  await runSuggestions(kv, { config, fetcher, now, trigger: "manual" })

  let [videos, suggestions, categories, subcategories] = await Promise.all([readVideos(kv), readSuggestions(kv), readCategories(kv), readSubcategories(kv)])
  assert.equal(reviewQueue({ suggestions, videos, validTargets: validTargetIds(categories, subcategories) }).length, 2)

  // archive the Drama subcategory: its suggestion leaves the queue…
  await kv.set({ [KEYS.subcategories]: subcategories.map((s) => (s.id === "brain-rot-drama" ? { ...s, archivedAt: NOW.toISOString() } : s)) })
  subcategories = await readSubcategories(kv)
  const queue = reviewQueue({ suggestions, videos, validTargets: validTargetIds(categories, subcategories) })
  assert.equal(queue.length, 1)

  // …and the next run asks about that video again
  const second = fakeOllama((_v, codes) => codes.get("Brain rot")!)
  const result = await runSuggestions(kv, { config, fetcher: second.fetcher, now, trigger: "manual" })
  assert.equal(result.suggested, 1)
  assert.equal(queue[0].videoId, "b")
  assert.equal((await readSuggestions(kv)).a.targetId, "brain-rot")
})

test("unanswered videos are retried, then left out of automatic runs after MAX_MISSES", async () => {
  const kv = await setup("a")
  const silent = fakeOllama(() => null)
  for (let i = 0; i < MAX_MISSES; i++) {
    const r = await runSuggestions(kv, { config, fetcher: silent.fetcher, now, trigger: "sync" })
    assert.equal(r.missed, 1)
  }
  const r = await runSuggestions(kv, { config, fetcher: silent.fetcher, now, trigger: "sync" })
  assert.equal(r.missed, 0)
  assert.match(r.message, /Nothing new/)
  // a manual run (the Review page's button) tries it again
  const answer = fakeOllama((_v, codes) => codes.get("Brain rot")!)
  const manual = await runSuggestions(kv, { config, fetcher: answer.fetcher, now, trigger: "manual" })
  assert.equal(manual.suggested, 1)
  assert.equal((await readAiState(kv)).misses.a, undefined)
})

test("connection failures stop the run with a readable message; turned-off config sends nothing", async () => {
  const kv = await setup("a", "b")
  let calls = 0
  const down: Fetcher = async () => { calls++; throw new TypeError("Failed to fetch") }
  const r = await runSuggestions(kv, { config, fetcher: down, now, trigger: "manual", batchSize: 1 })
  assert.equal(r.ok, false)
  assert.equal(calls, 1)
  assert.match((await readAiState(kv)).lastError ?? "", /Couldn’t reach/)

  const off = await runSuggestions(kv, { config: { ...config, enabled: false }, fetcher: down, now, trigger: "sync" })
  assert.equal(off.ok, false)
  assert.equal(calls, 1)
})

test("descriptions are fetched only when enabled and never stored", async () => {
  const kv = await setup("a")
  const { fetcher, prompts } = fakeOllama((_v, codes) => codes.get("Brain rot")!)
  await runSuggestions(kv, { config, fetcher, now, trigger: "manual", fetchDescription: async () => "A long rant about nothing" })
  assert.match(prompts[0], /description: A long rant about nothing/)
  assert.ok(!JSON.stringify(await readVideos(kv)).includes("rant"))
  assert.ok(!JSON.stringify(await readSuggestions(kv)).includes("rant"))

  const kv2 = await setup("a")
  const second = fakeOllama((_v, codes) => codes.get("Brain rot")!)
  await runSuggestions(kv2, { config: { ...config, includeDescriptions: false }, fetcher: second.fetcher, now, trigger: "manual", fetchDescription: async () => "should not appear" })
  assert.ok(!second.prompts[0].includes("description:"))
})
