import test from "node:test"
import assert from "node:assert/strict"
import { MemoryKV } from "./storage"
import { ensureInitialized, applySyncResult } from "./ledger"
import { AiError, defaultAiConfig, listModels, testConnection, type Fetcher } from "./ai"
import {
  MAX_QUESTIONS,
  buildDecisionRequest,
  buildDecisionTree,
  buildQuestions,
  buildState,
  decideVideos,
  readDecision,
  type DecisionNode
} from "./decision"
import { readSuggestions, runSuggestions } from "./suggestions"
import type { AiConfig, Category, Subcategory } from "./types"
import type { HistorySection } from "../utils/history-types"

const NOW = new Date(2026, 10, 2, 12, 0, 0)
const now = () => NOW
const ACCOUNT = "0123456789abcdef0123456789abcdef"

const clef: AiConfig = { ...defaultAiConfig(), enabled: true, accountId: ACCOUNT, apiKey: "cf-token" }
const laya: AiConfig = { ...defaultAiConfig(), enabled: true, provider: "laya", baseUrl: "http://localhost:8000/v1", model: "english" }

const tree: DecisionNode[] = [
  {
    targetId: "practical",
    name: "Practical how-tos",
    examples: ["Fix a leaking tap (DIY Dad)"],
    children: [
      { targetId: "practical-coding", name: "Coding", examples: ["Rust in 20 minutes (Let's Get Rusty)"], children: [] },
      { targetId: "practical-cooking", name: "Cooking", examples: [], children: [] }
    ]
  },
  { targetId: "news", name: "News", examples: [], children: [] },
  { targetId: "dup", name: "News", examples: [], children: [] }
]

/**
 * A fake decision server. `pick(title, questionId, options)` returns the
 * probabilities for each choice question; "fits" gets `fits`.
 */
function fakeDecision(
  pick: (title: string, qid: string, options: string[]) => Record<string, number>,
  opts: { fits?: number; cloudflare?: boolean } = {}
) {
  const bodies: any[] = []
  const urls: string[] = []
  const fetcher: Fetcher = async (url, init) => {
    urls.push(url)
    const body = JSON.parse(init.body!)
    bodies.push(body)
    const answers: Record<string, unknown> = {}
    for (const [qid, q] of Object.entries<any>(body.questions)) {
      if (q.type === "noul") answers[qid] = { type: "noul", noul: opts.fits ?? 0.9 }
      else {
        const probabilities = pick(body.state.title, qid, Object.keys(q.criteria))
        const choice = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0]
        answers[qid] = { type: "choice", choice, probabilities, confidence: 0.5 }
      }
    }
    const payload = { model: body.model, answers, usage: { input_tokens: 100, output_tokens: 0 } }
    return { ok: true, status: 200, text: async () => JSON.stringify(opts.cloudflare ? { result: payload, success: true, errors: [] } : payload) }
  }
  return { fetcher, bodies, urls }
}

const sure = (option: string, options: string[], p = 0.9): Record<string, number> =>
  Object.fromEntries(options.map((o) => [o, o === option ? p : (1 - p) / Math.max(1, options.length - 1)]))

test("questions: one per level, unique option names, a way out of every subcategory list", () => {
  const set = buildQuestions(tree)
  assert.deepEqual(Object.keys(set.questions), ["category", "sub1", "fits"])
  const top = set.questions.category as any
  assert.deepEqual(Object.keys(top.criteria), ["Practical how-tos", "News", "News (2)"])
  assert.match(top.criteria["Practical how-tos"], /Includes Coding, Cooking\. For example: “Fix a leaking tap \(DIY Dad\)”/)
  assert.equal(set.options.category["News (2)"], "dup")
  const sub = set.questions.sub1 as any
  assert.deepEqual(Object.keys(sub.criteria), ["Coding", "Cooking", "None of these"])
  assert.equal(set.options.sub1["None of these"], "practical")
  assert.equal(set.subQuestionOf.practical, "sub1")
  assert.equal((set.questions.fits as any).type, "noul")

  // never more questions than Cloudflare accepts
  const wide: DecisionNode[] = Array.from({ length: 80 }, (_, i) => ({
    targetId: `c${i}`, name: `Cat ${i}`, examples: [], children: [{ targetId: `s${i}`, name: "Sub", examples: [], children: [] }]
  }))
  assert.equal(Object.keys(buildQuestions(wide).questions).length, MAX_QUESTIONS)
})

test("the tree follows the live ladder, with the user's own examples", () => {
  const categories: Category[] = [
    { id: "b", name: "Second", emoji: "", color: "#000", valueScore: 0, order: 1 },
    { id: "a", name: " First ", emoji: "", color: "#000", valueScore: 0, order: 0 },
    { id: "z", name: "Archived", emoji: "", color: "#000", valueScore: 0, order: 2, archivedAt: "2026-01-01" }
  ] as Category[]
  const subcategories: Subcategory[] = [
    { id: "a1", parentId: "a", name: "Kid", emoji: "", order: 0 },
    { id: "a2", parentId: "a", name: "Gone", emoji: "", order: 1, archivedAt: "2026-01-01" }
  ] as Subcategory[]
  const videos: any = {
    v: { videoId: "v", title: "Filed here", channel: "Me", categoryOverride: "a1", autoCategoryId: null, lastSeenAt: "2026-01-01" }
  }
  const t = buildDecisionTree(categories, subcategories, videos)
  assert.deepEqual(t.map((n) => n.name), ["First", "Second"])
  assert.deepEqual(t[0].children.map((c) => c.name), ["Kid"])
  assert.deepEqual(t[0].children[0].examples, ["Filed here (Me)"])
})

test("state carries what the video is, never when or how much it was watched", () => {
  assert.deepEqual(buildState({ videoId: "x", title: "T", channel: "C", durationSec: 754, isShort: false, description: "D" }), {
    title: "T", channel: "C", length: "13 minutes", description: "D"
  })
  assert.deepEqual(buildState({ videoId: "x", title: "", channel: "", durationSec: 40, isShort: true }), {
    title: "(untitled)", length: "40 seconds", format: "YouTube Short"
  })
})

test("reading answers: subcategory, the parent itself, no fit, and doubt", () => {
  const set = buildQuestions(tree)
  const ans = (top: Record<string, number>, sub?: Record<string, number>, fits = 0.9, extra: any = {}) => ({
    category: { choice: Object.entries(top).sort((a, b) => b[1] - a[1])[0][0], probabilities: top, ...extra },
    ...(sub ? { sub1: { choice: Object.entries(sub).sort((a, b) => b[1] - a[1])[0][0], probabilities: sub } } : {}),
    fits: { noul: fits }
  })
  const coding = readDecision("v", ans({ "Practical how-tos": 0.9, News: 0.08, "News (2)": 0.02 }, { Coding: 0.95, Cooking: 0.03, "None of these": 0.02 }), set)!
  assert.equal(coding.targetId, "practical-coding")
  assert.equal(coding.confidence, "high")
  assert.equal(coding.reason, "Practical how-tos (90%), and within it Coding (95%). Next best category: News (8%).")

  const general = readDecision("v", ans({ "Practical how-tos": 0.6, News: 0.4 }, { Coding: 0.2, Cooking: 0.1, "None of these": 0.7 }), set)!
  assert.equal(general.targetId, "practical")
  assert.equal(general.confidence, "medium") // 0.6 × 0.7
  assert.match(general.reason, /^Practical how-tos \(60%\)\. No subcategory stands out\./)

  const leaf = readDecision("v", ans({ "Practical how-tos": 0.1, News: 0.85, "News (2)": 0.05 }), set)!
  assert.equal(leaf.targetId, "news")

  const none = readDecision("v", ans({ "Practical how-tos": 0.4, News: 0.35, "News (2)": 0.25 }, undefined, 0.1), set)!
  assert.equal(none.targetId, null)
  assert.equal(none.reason, "Probably fits none of your categories (10% chance it does). Closest: Practical how-tos.")

  // a confident pick outranks a low yes/no score
  const confident = readDecision("v", ans({ "Practical how-tos": 0.95, News: 0.05 }, { Coding: 0.9, Cooking: 0.05, "None of these": 0.05 }, 0.07), set)!
  assert.equal(confident.targetId, "practical-coding")

  // Laya's abstain / route-to-review caps confidence
  const doubtful = readDecision("v", ans({ "Practical how-tos": 0.99, News: 0.01 }, { Coding: 0.99, Cooking: 0, "None of these": 0.01 }, 0.9, { route: "review" }), set)!
  assert.equal(doubtful.confidence, "low")

  // unknown options and missing answers are ignored, not trusted
  assert.equal(readDecision("v", { category: { choice: "Made up", probabilities: { "Made up": 1 } } }, set), null)
  assert.equal(readDecision("v", undefined, set), null)
  const noProbs = readDecision("v", { category: { choice: "News", confidence: 0.3 } }, set)!
  assert.equal(noProbs.targetId, "news")
  assert.equal(noProbs.confidence, "low")
})

test("requests: Clef on Workers AI and the System One API (Jev, Laya)", () => {
  const set = buildQuestions(tree)
  const cf = buildDecisionRequest(clef, { title: "t" }, set.questions)
  assert.equal(cf.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/cloudflare/clef`)
  assert.equal(cf.headers.Authorization, "Bearer cf-token")
  assert.equal(JSON.parse(cf.body).model, "clef")
  const full = buildDecisionRequest({ ...clef, model: "@cf/cloudflare/clef-flash" }, {}, set.questions)
  assert.match(full.url, /\/ai\/run\/@cf\/cloudflare\/clef-flash$/)
  assert.equal(JSON.parse(full.body).model, "clef-flash")

  const local = buildDecisionRequest(laya, { title: "t" }, set.questions)
  assert.equal(local.url, "http://localhost:8000/v1/systemone")
  assert.equal(local.headers.Authorization, undefined)
  const jev = buildDecisionRequest({ ...laya, provider: "jev", baseUrl: "https://api.typesafe.ai/v1/", model: "jev-latest", apiKey: "k" }, {}, set.questions)
  assert.equal(jev.url, "https://api.typesafe.ai/v1/systemone")
  assert.equal(jev.headers.Authorization, "Bearer k")
  assert.deepEqual(Object.keys(JSON.parse(jev.body)), ["model", "state", "questions"])
})

test("decideVideos asks per video, skips unreadable answers, and stops on a key problem", async () => {
  const videos = ["Learn Rust traits", "Risotto tonight", "Garbled"].map((title, i) => ({ videoId: `v${i}`, title, channel: "", durationSec: 600, isShort: false }))
  const { fetcher, urls } = fakeDecision((title, qid, options) => {
    if (title === "Garbled") return {}
    if (qid === "category") return sure("Practical how-tos", options)
    return sure(title.includes("Rust") ? "Coding" : "Cooking", options)
  }, { cloudflare: true })
  const out = await decideVideos(clef, tree, videos, fetcher, 2)
  assert.equal(urls.length, 3)
  assert.deepEqual(out.map((p) => [p.videoId, p.targetId]), [["v0", "practical-coding"], ["v1", "practical-cooking"]])

  let calls = 0
  const denied: Fetcher = async () => {
    calls++
    return { ok: false, status: 401, text: async () => JSON.stringify({ result: null, success: false, errors: [{ code: 10000, message: "Authentication error" }] }) }
  }
  await assert.rejects(decideVideos(clef, tree, videos, denied, 1), (e: any) => e instanceof AiError && e.kind === "auth" && /Authentication error/.test(e.message))
  assert.equal(calls, 1)
})

test("Laya's FastAPI errors and a server that isn't a decision model read clearly", async () => {
  const unprocessable: Fetcher = async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ detail: "unknown model 'englsh'" }) })
  await assert.rejects(testConnection(laya, unprocessable), /unknown model 'englsh'/)
  const chatty: Fetcher = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [] }) })
  await assert.rejects(testConnection(laya, chatty), /can’t read its reply/)
})

test("a decision-model run fills the review queue like any other", async () => {
  const kv = new MemoryKV()
  await ensureInitialized(kv, NOW)
  const section: HistorySection = {
    dayLabel: "Today",
    items: [
      ["a", "Rust traits explained"],
      ["b", "Weeknight risotto"]
    ].map(([videoId, title]) => ({ videoId, title, channel: "Somebody", url: `https://www.youtube.com/watch?v=${videoId}`, watchState: "", durationSec: 600 }))
  }
  await applySyncResult(kv, { sections: [section], now: NOW })
  const { fetcher, bodies } = fakeDecision((title, qid, options) => {
    if (qid === "category") return sure("Practical how-tos", options)
    if (options.includes("Coding")) return sure(title.includes("Rust") ? "Coding" : "Cooking", options)
    return sure(options[0], options)
  }, { cloudflare: true })
  const r = await runSuggestions(kv, { config: clef, fetcher, now, trigger: "manual" })
  assert.equal(r.ok, true)
  assert.equal(r.suggested, 2)
  const s = await readSuggestions(kv)
  assert.equal(s.a.targetId, "practical-coding")
  assert.equal(s.b.targetId, "practical-cooking")
  assert.equal(s.a.provider, "clef")
  assert.equal(s.a.status, "pending")
  assert.match(s.a.reason, /^Practical how-tos \(90%\), and within it Coding \(90%\)\./)
  // each request is one video, described by what it is
  assert.equal(bodies.length, 2)
  assert.deepEqual(Object.keys(bodies[0].state).sort(), ["channel", "length", "title"])
})

test("decision servers list their fixed models without a request, and the pasta check works", async () => {
  let calls = 0
  const never: Fetcher = async () => { calls++; throw new Error("no") }
  assert.deepEqual(await listModels(clef, never), ["clef", "clef-flash", "clef-omni"])
  assert.equal(calls, 0)
  const good = fakeDecision((_t, _q, options) => sure("Cooking", options))
  assert.match(await testConnection(laya, good.fetcher), /^Connected\. english answered correctly/)
  const wrong = fakeDecision((_t, _q, options) => sure("Music", options))
  assert.match(await testConnection(laya, wrong.fetcher), /wrong category/)
})
