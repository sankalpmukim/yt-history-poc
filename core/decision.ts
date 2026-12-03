/**
 * Decision models: Typesafe Jev, Laya and Cloudflare Clef.
 *
 * A decision model doesn't write an answer. It reads a "state" (here: one
 * video) and typed questions, and returns a probability for every option in a
 * single forward pass. That suits category picking well: the answer is always
 * one of the user's own categories, the odds are real numbers rather than a
 * model's opinion of itself, and a video takes well under a second.
 *
 * All three speak the same wire format (Jev's "System One" API):
 *   request  { model, state, questions: { id: { type: "choice", instructions, criteria: { option: description } } } }
 *   response { answers: { id: { type: "choice", choice, probabilities: { option: p }, confidence } }, usage }
 * Cloudflare wraps the response in `{ result, success, errors }` and takes the
 * model in the path as well.
 *
 * The ladder is asked as a tree, in one request per video: one question picks
 * the top-level category, one question per category (with subcategories)
 * picks within it, and a yes/no ("noul") question asks whether anything fits
 * at all. Questions are answered independently, so asking all of them costs
 * about the same as asking one.
 *
 * Pure module. Network access goes through the injected `Fetcher`.
 */

import type { AiConfidence, AiConfig, Category, Subcategory, VideoRecord } from "./types"
import { AiError, apiRoot, buildTargets, presetOf, sendJson, type Fetcher, type ParsedSuggestion } from "./ai"

/** Cloudflare's per-request question limit; Jev and Laya allow more. */
export const MAX_QUESTIONS = 64

export interface DecisionNode {
  targetId: string
  name: string
  /** up to two titles the user already filed here: "Title (Channel)" */
  examples: string[]
  children: DecisionNode[]
}

export interface DecisionVideo {
  videoId: string
  title: string
  channel: string
  durationSec: number | null
  isShort: boolean | null
  description?: string | null
}

export interface ChoiceQuestion {
  type: "choice"
  instructions: string
  criteria: Record<string, string>
}
export interface NoulQuestion {
  type: "noul"
  instructions: string
}
export type DecisionQuestion = ChoiceQuestion | NoulQuestion

export interface QuestionSet {
  questions: Record<string, DecisionQuestion>
  /** option text -> target id, per choice question */
  options: Record<string, Record<string, string>>
  /** sub-question id per top-level target id */
  subQuestionOf: Record<string, string>
  /** the "none of the more specific ones" option per sub-question */
  generalOption: Record<string, string>
}

/** The live ladder as a tree, each node with the user's own examples. */
export function buildDecisionTree(
  categories: Category[],
  subcategories: Subcategory[],
  videos: Record<string, VideoRecord>,
  maxExamples = 2
): DecisionNode[] {
  const examples = new Map(buildTargets(categories, subcategories, videos, maxExamples).map((t) => [t.targetId, t.examples]))
  return [...categories]
    .filter((c) => !c.archivedAt)
    .sort((a, b) => a.order - b.order)
    .map((c) => ({
      targetId: c.id,
      name: c.name.trim(),
      examples: examples.get(c.id) ?? [],
      children: subcategories
        .filter((s) => s.parentId === c.id && !s.archivedAt)
        .sort((a, b) => a.order - b.order)
        .map((s) => ({ targetId: s.id, name: s.name.trim(), examples: examples.get(s.id) ?? [], children: [] }))
    }))
}

/** Option names are JSON keys, so they must be unique within a question. */
function uniqueKey(name: string, taken: Set<string>): string {
  const base = name || "Unnamed"
  let key = base
  for (let n = 2; taken.has(key); n++) key = `${base} (${n})`
  taken.add(key)
  return key
}

function describe(node: DecisionNode): string {
  const parts: string[] = []
  if (node.children.length) parts.push(`Includes ${node.children.map((c) => c.name).join(", ")}.`)
  if (node.examples.length) parts.push(`For example: ${node.examples.map((e) => `“${e}”`).join("; ")}.`)
  return parts.join(" ") || node.name
}

export function buildQuestions(tree: DecisionNode[]): QuestionSet {
  const questions: Record<string, DecisionQuestion> = {}
  const options: Record<string, Record<string, string>> = {}
  const subQuestionOf: Record<string, string> = {}
  const generalOption: Record<string, string> = {}

  const topTaken = new Set<string>()
  const top: Record<string, string> = {}
  const topCriteria: Record<string, string> = {}
  for (const node of tree) {
    const key = uniqueKey(node.name, topTaken)
    top[key] = node.targetId
    topCriteria[key] = describe(node)
  }
  questions.category = {
    type: "choice",
    instructions: "Which of this viewer’s own categories does this YouTube video belong in? Use the descriptions and examples: they show how this viewer files videos.",
    criteria: topCriteria
  }
  options.category = top

  // one question per category with subcategories; leave room for the two others
  const withSubs = tree.filter((n) => n.children.length > 0).slice(0, MAX_QUESTIONS - 2)
  withSubs.forEach((node, i) => {
    const id = `sub${i + 1}`
    const taken = new Set<string>()
    const map: Record<string, string> = {}
    const criteria: Record<string, string> = {}
    for (const child of node.children) {
      const key = uniqueKey(child.name, taken)
      map[key] = child.targetId
      criteria[key] = child.examples.length ? `For example: ${child.examples.map((e) => `“${e}”`).join("; ")}.` : child.name
    }
    const general = uniqueKey("None of these", taken)
    map[general] = node.targetId
    criteria[general] = `${node.name}, but none of the more specific kinds above.`
    questions[id] = {
      type: "choice",
      instructions: `If this video belongs in “${node.name}”, which kind is it?`,
      criteria
    }
    options[id] = map
    subQuestionOf[node.targetId] = id
    generalOption[id] = general
  })

  questions.fits = {
    type: "noul",
    instructions: `Does this video clearly belong in one of these categories: ${tree.map((n) => n.name).join(", ")}?`
  }
  return { questions, options, subQuestionOf, generalOption }
}

function fmtLength(sec: number | null): string | undefined {
  if (sec == null) return undefined
  if (sec < 60) return `${Math.round(sec)} seconds`
  const m = Math.round(sec / 60)
  return m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** What the model reads about one video. Nothing about when or how much it was watched. */
export function buildState(v: DecisionVideo): Record<string, string> {
  const state: Record<string, string> = { title: v.title || "(untitled)" }
  if (v.channel) state.channel = v.channel
  const length = fmtLength(v.durationSec)
  if (length) state.length = length
  if (v.isShort) state.format = "YouTube Short"
  if (v.description) state.description = v.description
  return state
}

/* ------------------------------------------------------------------ */
/* reading answers                                                     */
/* ------------------------------------------------------------------ */

interface ChoiceAnswer {
  choice?: unknown
  confidence?: unknown
  probabilities?: Record<string, unknown>
  abstain?: unknown
  route?: unknown
}

/** The picked option and its probability; tolerant of servers that omit one of the two. */
function readChoice(answer: ChoiceAnswer | undefined, known: Record<string, string>): { key: string; p: number; runnerUp: { key: string; p: number } | null; doubtful: boolean } | null {
  if (!answer || typeof answer !== "object") return null
  const probs: Array<[string, number]> = Object.entries(answer.probabilities ?? {})
    .map(([k, v]) => [k, Number(v)] as [string, number])
    .filter(([k, v]) => k in known && Number.isFinite(v))
    .sort((a, b) => b[1] - a[1])
  const key = typeof answer.choice === "string" && answer.choice in known ? answer.choice : probs[0]?.[0]
  if (!key) return null
  const stated = Number(answer.confidence)
  const p = probs.find(([k]) => k === key)?.[1] ?? (probs.length ? 0 : Number.isFinite(stated) ? stated : 0.5)
  const other = probs.find(([k]) => k !== key)
  return {
    key,
    p,
    runnerUp: other ? { key: other[0], p: other[1] } : null,
    // Laya flags answers it would send to a person
    doubtful: answer.abstain === true || answer.route === "review"
  }
}

const pct = (p: number) => `${Math.round(p * 100)}%`

/** Below this, the model is saying nothing on the ladder fits. */
export const NO_FIT_BELOW = 0.2

export function confidenceFrom(score: number, doubtful: boolean): AiConfidence {
  if (doubtful) return "low"
  return score >= 0.7 ? "high" : score >= 0.4 ? "medium" : "low"
}

export function readDecision(videoId: string, answers: Record<string, any> | undefined, set: QuestionSet): ParsedSuggestion | null {
  if (!answers || typeof answers !== "object") return null
  const top = readChoice(answers.category, set.options.category)
  if (!top) return null
  const fitsRaw = Number(answers.fits?.noul)
  const fits = Number.isFinite(fitsRaw) ? fitsRaw : null

  // a confident pick outranks a low "fits" score: some models (Laya) read the
  // yes/no question far more loosely than the choice itself
  if (fits != null && fits < NO_FIT_BELOW && top.p < 0.5) {
    return {
      videoId,
      targetId: null,
      confidence: "medium",
      reason: `Probably fits none of your categories (${pct(fits)} chance it does). Closest: ${top.key}.`
    }
  }

  const parentId = set.options.category[top.key]
  let targetId = parentId
  let score = top.p
  let doubtful = top.doubtful
  let reason = `${top.key} (${pct(top.p)})`
  const subId = set.subQuestionOf[parentId]
  const sub = subId ? readChoice(answers[subId], set.options[subId]) : null
  if (subId && sub) {
    targetId = set.options[subId][sub.key]
    score *= sub.p
    doubtful ||= sub.doubtful
    reason += sub.key === set.generalOption[subId] ? ". No subcategory stands out" : `, and within it ${sub.key} (${pct(sub.p)})`
  }
  reason += "."
  if (top.runnerUp && top.runnerUp.p >= 0.05) reason += ` Next best category: ${top.runnerUp.key} (${pct(top.runnerUp.p)}).`
  if (fits != null && fits < 0.5) score *= 0.75
  return { videoId, targetId, confidence: confidenceFrom(score, doubtful), reason }
}

/* ------------------------------------------------------------------ */
/* the wire                                                            */
/* ------------------------------------------------------------------ */

export function isDecisionConfig(config: AiConfig): boolean {
  return presetOf(config.provider).kind === "decision"
}

/** Cloudflare takes "@cf/cloudflare/clef" in the path and "clef" in the body. */
function cloudflareModel(model: string): { path: string; body: string } {
  const m = model.trim()
  if (m.startsWith("@")) return { path: m, body: m.split("/").pop() || m }
  return { path: `@cf/cloudflare/${m}`, body: m }
}

export function buildDecisionRequest(config: AiConfig, state: unknown, questions: Record<string, DecisionQuestion>) {
  const preset = presetOf(config.provider)
  const root = apiRoot(config.baseUrl)
  const key = config.apiKey.trim()
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (key) headers.Authorization = `Bearer ${key}`
  if (preset.protocol === "cloudflare") {
    const m = cloudflareModel(config.model)
    return {
      url: `${root}/accounts/${encodeURIComponent(config.accountId.trim())}/ai/run/${m.path}`,
      method: "POST" as const,
      headers,
      body: JSON.stringify({ model: m.body, state, questions })
    }
  }
  return {
    url: `${root}/systemone`,
    method: "POST" as const,
    headers,
    body: JSON.stringify({ model: config.model.trim(), state, questions })
  }
}

/** One request: the answers object, unwrapped from Cloudflare's envelope. */
export async function askDecision(
  config: AiConfig,
  state: unknown,
  questions: Record<string, DecisionQuestion>,
  fetcher: Fetcher,
  timeoutMs = 60_000
): Promise<Record<string, any>> {
  const body = await sendJson(config, buildDecisionRequest(config, state, questions), fetcher, timeoutMs)
  const answers = body?.result?.answers ?? body?.answers
  if (!answers || typeof answers !== "object") {
    throw new AiError("The server answered, but YT Ledger can’t read its reply. Check the server address and model name.", "parse")
  }
  return answers
}

/**
 * Ask about each video, a few at a time. Videos whose answer can't be read are
 * left out (the run counts them as missed). A connection, key or account
 * problem stops everything, since the next video would fail the same way.
 */
export async function decideVideos(
  config: AiConfig,
  tree: DecisionNode[],
  videos: DecisionVideo[],
  fetcher: Fetcher,
  concurrency = 4
): Promise<ParsedSuggestion[]> {
  const set = buildQuestions(tree)
  const out: ParsedSuggestion[] = []
  let fatal: unknown = null
  let next = 0
  const worker = async () => {
    while (fatal == null && next < videos.length) {
      const v = videos[next++]
      try {
        const answers = await askDecision(config, buildState(v), set.questions, fetcher)
        const parsed = readDecision(v.videoId, answers, set)
        if (parsed) out.push(parsed)
      } catch (e) {
        if (e instanceof AiError && (e.kind === "parse" || e.kind === "timeout")) continue
        fatal = e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, videos.length)) }, worker))
  if (fatal != null) throw fatal
  return videos.map((v) => out.find((p) => p.videoId === v.videoId)).filter((p): p is ParsedSuggestion => p != null)
}

/** The same pasta check the chat models get. */
export async function testDecisionConnection(config: AiConfig, fetcher: Fetcher): Promise<string> {
  const tree: DecisionNode[] = [
    { targetId: "cooking", name: "Cooking", examples: [], children: [] },
    { targetId: "music", name: "Music", examples: [], children: [] }
  ]
  const set = buildQuestions(tree)
  const started = Date.now()
  const answers = await askDecision(
    config,
    buildState({ videoId: "test", title: "Perfect pasta carbonara in 10 minutes", channel: "Kitchen Basics", durationSec: 600, isShort: false }),
    set.questions,
    fetcher,
    120_000
  )
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const parsed = readDecision("test", answers, set)
  if (!parsed) throw new AiError("The model answered, but not in a form YT Ledger can read. Check the model name.", "parse")
  if (parsed.targetId !== "cooking") {
    return `Connected in ${seconds}s, but the model filed a pasta recipe under the wrong category. Suggestions may be unreliable; try another model.`
  }
  return `Connected. ${config.model.trim()} answered correctly in ${seconds}s.`
}
