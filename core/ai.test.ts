import test from "node:test"
import assert from "node:assert/strict"
import {
  AI_PROVIDERS,
  AiError,
  buildChatRequest,
  buildTargets,
  buildUserPrompt,
  callModel,
  configProblem,
  defaultAiConfig,
  destinationOf,
  extractJson,
  listModels,
  normalizeAiConfig,
  originPatternFor,
  parseSuggestions,
  readChatText,
  responseSchema,
  testConnection,
  toPromptVideos,
  type Fetcher,
  type PromptTarget,
  type PromptVideo
} from "./ai"
import { extractDescription } from "./duration"
import type { AiConfig, Category, Subcategory, VideoRecord } from "./types"

const cats: Category[] = [
  { id: "tech", name: "Software Tech", emoji: "💻", color: "#000", valueScore: 5, order: 0 },
  { id: "fun", name: "Intentional entertainment", emoji: "🎬", color: "#000", valueScore: 3, order: 1 },
  { id: "old", name: "Old stuff", emoji: "📦", color: "#000", valueScore: 0, order: 2, archivedAt: "2026-01-01T00:00:00Z" }
]
const subs: Subcategory[] = [
  { id: "tech-funny", parentId: "tech", name: "Funny", emoji: "•", order: 1 },
  { id: "tech-learning", parentId: "tech", name: "Learning", emoji: "•", order: 0 },
  { id: "fun-funny", parentId: "fun", name: "Funny", emoji: "•", order: 0 },
  { id: "fun-gone", parentId: "fun", name: "Gone", emoji: "•", order: 1, archivedAt: "2026-01-01T00:00:00Z" }
]

function video(id: string, patch: Partial<VideoRecord> = {}): VideoRecord {
  return {
    videoId: id,
    title: `Title ${id}`,
    channel: "Chan",
    url: `https://www.youtube.com/watch?v=${id}`,
    durationSec: 600,
    durationSource: "overlay",
    isShort: false,
    categoryOverride: null,
    autoCategoryId: null,
    appliedRuleId: null,
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: "2026-11-01T00:00:00Z",
    ...patch
  }
}

const cfg = (patch: Partial<AiConfig> = {}): AiConfig => ({ ...defaultAiConfig(), enabled: true, provider: "ollama", baseUrl: "http://localhost:11434", model: "llama3.2:3b", ...patch })

test("buildTargets: live ladder order, subcategory paths, examples prefer manual picks", () => {
  const videos = {
    a: video("a", { title: "Rust in 100 seconds", channel: "Fireship", autoCategoryId: "tech-learning", lastSeenAt: "2026-11-05T00:00:00Z" }),
    b: video("b", { title: "Intro to Go", categoryOverride: "tech-learning", lastSeenAt: "2026-11-01T00:00:00Z" }),
    c: video("c", { title: "Third", autoCategoryId: "tech-learning", lastSeenAt: "2026-11-02T00:00:00Z" }),
    d: video("d", { title: "Archived pick", categoryOverride: "old" })
  }
  const targets = buildTargets(cats, subs, videos)
  assert.deepEqual(
    targets.map((t) => [t.code, t.path]),
    [
      ["c1", "Software Tech"],
      ["c2", "Software Tech › Learning"],
      ["c3", "Software Tech › Funny"],
      ["c4", "Intentional entertainment"],
      ["c5", "Intentional entertainment › Funny"]
    ]
  )
  assert.deepEqual(targets[1].examples, ["Intro to Go (Chan)", "Rust in 100 seconds (Fireship)"])
})

test("prompt and schema list every target and video by code", () => {
  const targets = buildTargets(cats, subs, {})
  const videos = toPromptVideos([{ ...video("x", { title: "Funny cat", isShort: true, durationSec: 45 }), description: "Cats being cats" }])
  const prompt = buildUserPrompt(targets, videos)
  assert.match(prompt, /c5 = Intentional entertainment › Funny/)
  assert.match(prompt, /v1: "Funny cat" \(channel: Chan, 45s, a Short\)/)
  assert.match(prompt, /description: Cats being cats/)
  const schema = responseSchema(targets, videos) as any
  const item = schema.properties.suggestions.items
  assert.deepEqual(item.properties.video.enum, ["v1"])
  assert.deepEqual(item.properties.category.enum, ["c1", "c2", "c3", "c4", "c5", "none"])
  assert.equal(item.additionalProperties, false)
})

const T: PromptTarget[] = [
  { code: "c1", targetId: "tech", path: "Software Tech", examples: [] },
  { code: "c2", targetId: "tech-funny", path: "Software Tech › Funny", examples: [] },
  { code: "c3", targetId: "fun-funny", path: "Intentional entertainment › Funny", examples: [] },
  { code: "c4", targetId: "fun", path: "Intentional entertainment", examples: [] }
]
const V: PromptVideo[] = [
  { code: "v1", videoId: "AAA", title: "a", channel: "", durationSec: null, isShort: null },
  { code: "v2", videoId: "BBB", title: "b", channel: "", durationSec: null, isShort: null },
  { code: "v3", videoId: "CCC", title: "c", channel: "", durationSec: null, isShort: null }
]

test("parseSuggestions: the happy path maps codes to ids", () => {
  const out = parseSuggestions(
    JSON.stringify({
      suggestions: [
        { video: "v1", category: "c2", confidence: "high", reason: "Programming joke" },
        { video: "v2", category: "none", confidence: "low", reason: "No fit" },
        { video: "v9", category: "c1", confidence: "high", reason: "unknown video" },
        { video: "v3", category: "c99", confidence: "high", reason: "unknown category" }
      ]
    }),
    T,
    V
  )
  assert.deepEqual(out, [
    { videoId: "AAA", targetId: "tech-funny", confidence: "high", reason: "Programming joke" },
    { videoId: "BBB", targetId: null, confidence: "low", reason: "No fit" }
  ])
})

test("parseSuggestions: tolerates fences, bare arrays, paths, keyed objects and numeric confidence", () => {
  const fenced = 'Sure! Here you go:\n```json\n[{"video":"v1","category":"Software Tech","confidence":0.92,"reason":"x"}]\n```'
  assert.deepEqual(parseSuggestions(fenced, T, V).map((s) => [s.targetId, s.confidence]), [["tech", "high"]])

  const pathy = '{"suggestions":[{"video":"V2","category":"Intentional entertainment > Funny","confidence":"Medium","reason":"y"}]}'
  assert.deepEqual(parseSuggestions(pathy, T, V).map((s) => [s.videoId, s.targetId, s.confidence]), [["BBB", "fun-funny", "medium"]])

  // an ambiguous leaf name ("Funny") resolves to nothing rather than a guess
  const leaf = '{"v1":{"category":"Funny","confidence":40}, "v3": "c4"}'
  assert.deepEqual(parseSuggestions(leaf, T, V).map((s) => [s.videoId, s.targetId, s.confidence]), [["CCC", "fun", "low"]])

  const chatty = 'The answer is {"suggestions":[{"video":"v1","category":"c1 (Software Tech)","confidence":"high","reason":"a \\"quoted\\" }"}]} hope that helps'
  assert.equal(parseSuggestions(chatty, T, V)[0].targetId, "tech")

  assert.throws(() => extractJson("no json here"), AiError)
})

test("buildChatRequest: each protocol's endpoint, auth and JSON mode", () => {
  const schema = { type: "object" }
  const anthropic = buildChatRequest(cfg({ provider: "anthropic", baseUrl: "https://api.anthropic.com/v1/", model: "claude-opus-5-5", apiKey: "k" }), "sys", "usr", schema)
  assert.equal(anthropic.url, "https://api.anthropic.com/v1/messages")
  assert.equal(anthropic.headers["x-api-key"], "k")
  assert.equal(anthropic.headers["anthropic-version"], "2026-10-21")
  assert.equal(anthropic.headers["anthropic-dangerous-direct-browser-access"], "true")
  const ab = JSON.parse(anthropic.body!)
  assert.deepEqual(ab.output_config, { effort: "low", format: { type: "json_schema", schema } })
  assert.equal(ab.temperature, undefined)
  assert.equal(ab.system, "sys")

  const oldClaude = JSON.parse(buildChatRequest(cfg({ provider: "anthropic", model: "claude-haiku-4-5", apiKey: "k" }), "s", "u", null).body!)
  assert.equal(oldClaude.output_config, undefined)

  const openai = buildChatRequest(cfg({ provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini", apiKey: "sk" }), "s", "u", schema)
  assert.equal(openai.url, "https://api.openai.com/v1/chat/completions")
  assert.equal(openai.headers.Authorization, "Bearer sk")
  assert.equal(JSON.parse(openai.body!).response_format.json_schema.strict, true)

  const local = buildChatRequest(cfg({ provider: "lmstudio", baseUrl: "http://localhost:1234/v1", model: "m", apiKey: "" }), "s", "u", null)
  assert.equal(local.headers.Authorization, undefined)
  assert.equal(JSON.parse(local.body!).response_format, undefined)

  const gemini = buildChatRequest(cfg({ provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "models/gemini-2.5-flash", apiKey: "g" }), "s", "u", schema)
  assert.equal(gemini.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent")
  assert.equal(gemini.headers["x-goog-api-key"], "g")
  assert.equal(JSON.parse(gemini.body!).generationConfig.responseMimeType, "application/json")

  const ollama = buildChatRequest(cfg(), "s", "u", schema)
  assert.equal(ollama.url, "http://localhost:11434/api/chat")
  const ob = JSON.parse(ollama.body!)
  assert.deepEqual(ob.format, schema)
  assert.equal(ob.stream, false)
  assert.equal(ob.options.num_ctx, 8192)
})

test("readChatText: each protocol, plus refusals", () => {
  assert.equal(readChatText("openai", { choices: [{ message: { content: "{}" } }] }), "{}")
  assert.equal(readChatText("anthropic", { content: [{ type: "thinking", thinking: "" }, { type: "text", text: "{\"a\":1}" }] }), "{\"a\":1}")
  assert.equal(readChatText("gemini", { candidates: [{ content: { parts: [{ text: "x", thought: true }, { text: "{}" }] } }] }), "{}")
  assert.equal(readChatText("ollama", { message: { content: "{}" } }), "{}")
  assert.throws(() => readChatText("anthropic", { stop_reason: "refusal", content: [] }), (e: any) => e.kind === "refusal")
})

function fakeFetch(handler: (url: string, body: any) => { status?: number; json?: unknown; text?: string }): { fetcher: Fetcher; calls: Array<{ url: string; body: any }> } {
  const calls: Array<{ url: string; body: any }> = []
  const fetcher: Fetcher = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, body })
    const r = handler(url, body)
    const status = r.status ?? 200
    return { ok: status < 300, status, text: async () => r.text ?? JSON.stringify(r.json ?? {}) }
  }
  return { fetcher, calls }
}

test("callModel: a schema the server rejects is retried once without it", async () => {
  const { fetcher, calls } = fakeFetch((_url, body) =>
    body.response_format ? { status: 400, json: { error: { message: "response_format not supported" } } } : { json: { choices: [{ message: { content: "ok" } }] } }
  )
  const text = await callModel(cfg({ provider: "custom", baseUrl: "http://10.0.0.2:8000/v1", model: "m" }), "s", "u", { type: "object" }, fetcher)
  assert.equal(text, "ok")
  assert.equal(calls.length, 2)
})

test("callModel: errors become plain-language AiErrors", async () => {
  const ollama403 = fakeFetch(() => ({ status: 403, text: "" }))
  await assert.rejects(callModel(cfg(), "s", "u", null, ollama403.fetcher), /OLLAMA_ORIGINS/)
  const badKey = fakeFetch(() => ({ status: 401, json: { error: { message: "invalid x-api-key" } } }))
  await assert.rejects(
    callModel(cfg({ provider: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-opus-5-5", apiKey: "bad" }), "s", "u", null, badKey.fetcher),
    (e: any) => e.kind === "auth" && /invalid x-api-key/.test(e.message)
  )
  const down: Fetcher = async () => { throw new TypeError("Failed to fetch") }
  await assert.rejects(callModel(cfg(), "s", "u", null, down), /Couldn’t reach localhost:11434.*running/)
})

test("listModels reads each provider's list shape", async () => {
  const ollama = fakeFetch(() => ({ json: { models: [{ name: "llama3.2:3b" }, { name: "gemma3:4b" }] } }))
  assert.deepEqual(await listModels(cfg(), ollama.fetcher), ["gemma3:4b", "llama3.2:3b"])
  const gemini = fakeFetch(() => ({ json: { models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }] } }))
  assert.deepEqual(await listModels(cfg({ provider: "gemini", baseUrl: "https://x/v1beta", apiKey: "k" }), gemini.fetcher), ["gemini-2.5-flash"])
  const openai = fakeFetch((url) => { assert.equal(url, "https://api.openai.com/v1/models"); return { json: { data: [{ id: "gpt-5-mini" }] } } })
  assert.deepEqual(await listModels(cfg({ provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "k" }), openai.fetcher), ["gpt-5-mini"])
})

test("testConnection checks the model can actually file a video", async () => {
  const good = fakeFetch(() => ({ json: { message: { content: '{"suggestions":[{"video":"v1","category":"c1","confidence":"high","reason":"pasta"}]}' } } }))
  assert.match(await testConnection(cfg({ model: "llama3.2:3b" }), good.fetcher), /^Connected\. llama3\.2:3b answered correctly/)
  const wrong = fakeFetch(() => ({ json: { message: { content: '{"suggestions":[{"video":"v1","category":"c2","confidence":"high","reason":"?"}]}' } } }))
  assert.match(await testConnection(cfg(), wrong.fetcher), /wrong category/)
  await assert.rejects(testConnection(cfg({ provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "" }), good.fetcher), /API key/)
})

test("config helpers: defaults are off and start on Clef, problems are named, patterns drop ports", () => {
  const d = defaultAiConfig()
  assert.equal(d.enabled, false)
  assert.equal(d.provider, "clef")
  assert.equal(d.accountId, "")
  assert.equal(configProblem(d), "Add your Cloudflare account ID.")
  assert.match(configProblem({ ...d, accountId: "abc" })!, /doesn’t look right/)
  assert.equal(configProblem({ ...d, accountId: "0123456789abcdef0123456789abcdef" }), "Add your API key.")
  assert.equal(configProblem({ ...d, accountId: "0123456789abcdef0123456789abcdef", apiKey: "t" }), null)
  assert.equal(normalizeAiConfig({ provider: "nope", enabled: true }).provider, "clef")
  assert.equal(normalizeAiConfig({ provider: "ollama" }).accountId, "")
  assert.equal(normalizeAiConfig({ enabled: true }).enabled, true)
  assert.equal(configProblem(cfg({ model: "" })), "Choose a model.")
  assert.equal(configProblem(cfg({ baseUrl: "localhost:11434" })), "The server address must start with http:// or https://.")
  assert.equal(originPatternFor("http://localhost:11434/v1"), "http://localhost/*")
  assert.equal(originPatternFor("https://api.anthropic.com/v1"), "https://api.anthropic.com/*")
  assert.equal(originPatternFor("ftp://x"), null)
  assert.ok(AI_PROVIDERS.every((p) => p.baseUrl === "" || originPatternFor(p.baseUrl)))
})

test("extractDescription decodes, drops links and truncates", () => {
  const html = `..."shortDescription":"Line one\\nSee https://example.com/x for more \\"quoted\\" \\u0026 done",...`
  assert.equal(extractDescription(html), 'Line one See for more "quoted" & done')
  assert.equal(extractDescription(`"shortDescription":"${"a".repeat(500)}"`)!.length, 400)
  assert.equal(extractDescription("nothing"), null)
})

test("destinationOf names the provider, or the host for any other address", () => {
  const base = defaultAiConfig()
  assert.deepEqual(destinationOf({ ...base, provider: "ollama", baseUrl: "http://localhost:11434" }), { local: true, name: "Ollama" })
  assert.deepEqual(destinationOf({ ...base, provider: "ollama", baseUrl: "http://192.168.1.20:11434" }), { local: false, name: "192.168.1.20:11434" })
  assert.deepEqual(destinationOf({ ...base, provider: "anthropic", baseUrl: "https://api.anthropic.com/v1/" }), { local: false, name: "Anthropic" })
  assert.deepEqual(destinationOf({ ...base, provider: "custom", baseUrl: "https://api.groq.com/openai/v1" }), { local: false, name: "api.groq.com" })
  assert.deepEqual(destinationOf({ ...base, provider: "custom", baseUrl: "not a url" }), { local: false, name: "your server" })
})
