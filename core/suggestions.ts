/**
 * AI suggestion runs and the review queue.
 *
 * A suggestion is a middle state: the model has a guess, but the video stays
 * uncategorized (in totals, budgets and on YouTube) until the user reviews
 * it. Approving writes a manual `categoryOverride` — exactly as if the user
 * had picked it — so "manual always wins" still holds and rules never undo it.
 *
 *  - runSuggestions: pick candidates, ask the model in batches, store pending
 *  - approveSuggestions / dismissSuggestions: the review actions
 *  - closeSuggestions: any manual pick also settles a pending suggestion
 *
 * Pure apart from the injected KV and Fetcher.
 */

import type { AiConfig, AiRunState, AiSuggestion, VideoRecord, WatchEvent } from "./types"
import { KEYS } from "./types"
import type { KV } from "./storage"
import { readCategories, readEventShards, readSubcategories, readVideos } from "./storage"
import { effectiveCategoryId } from "./rules"
import { validTargetIds } from "./taxonomy"
import { runRulesPass } from "./ledger"
import {
  AiError,
  SYSTEM_PROMPT,
  buildTargets,
  buildUserPrompt,
  callModel,
  configProblem,
  isLocalUrl,
  parseSuggestions,
  responseSchema,
  toPromptVideos,
  type Fetcher
} from "./ai"
import { buildDecisionTree, decideVideos, isDecisionConfig } from "./decision"

/** after this many runs without a usable answer, a video is left alone */
export const MAX_MISSES = 2
export const AUTO_RUN_LIMIT = 40
export const MANUAL_RUN_LIMIT = 300

export function emptyAiState(): AiRunState {
  return {
    running: false,
    trigger: null,
    startedAt: null,
    finishedAt: null,
    done: 0,
    total: 0,
    lastMessage: "",
    lastError: null,
    misses: {}
  }
}

export async function readSuggestions(kv: KV): Promise<Record<string, AiSuggestion>> {
  const s = await kv.get(KEYS.aiSuggestions)
  return s && typeof s === "object" ? (s as Record<string, AiSuggestion>) : {}
}

export async function readAiState(kv: KV): Promise<AiRunState> {
  const s = await kv.get(KEYS.aiState)
  return s && typeof s === "object" ? { ...emptyAiState(), ...(s as AiRunState) } : emptyAiState()
}

async function patchAiState(kv: KV, patch: Partial<AiRunState>): Promise<AiRunState> {
  const next = { ...(await readAiState(kv)), ...patch }
  await kv.set({ [KEYS.aiState]: next })
  return next
}

/**
 * Pending suggestions that still need a decision: the video is still
 * uncategorized and the suggested target (if any) is still live.
 */
export function reviewQueue(params: {
  suggestions: Record<string, AiSuggestion>
  videos: Record<string, VideoRecord>
  validTargets: Set<string>
}): AiSuggestion[] {
  return Object.values(params.suggestions)
    .filter((s) => {
      if (s.status !== "pending") return false
      const v = params.videos[s.videoId]
      if (!v || effectiveCategoryId(v) != null) return false
      return s.targetId == null || params.validTargets.has(s.targetId)
    })
    .sort((a, b) => {
      const rank = (s: AiSuggestion) => (s.targetId == null ? 3 : s.confidence === "high" ? 0 : s.confidence === "medium" ? 1 : 2)
      return rank(a) - rank(b) || (params.videos[b.videoId]?.lastSeenAt ?? "").localeCompare(params.videos[a.videoId]?.lastSeenAt ?? "")
    })
}

/**
 * Uncategorized, watched videos the model hasn't looked at yet. A pending
 * suggestion whose target was archived or deleted is asked again; reviewed
 * ones (accepted, changed, dismissed) never are. A video the model failed to
 * answer MAX_MISSES times is left out of automatic runs, so one stubborn title
 * can't eat every sync, but a manual run (`retryMissed`) tries it again.
 */
export function suggestionCandidates(params: {
  videos: Record<string, VideoRecord>
  events: WatchEvent[]
  suggestions: Record<string, AiSuggestion>
  validTargets: Set<string>
  misses: Record<string, number>
  only?: string[]
  retryMissed?: boolean
}): VideoRecord[] {
  const watched = new Set(params.events.map((e) => e.videoId))
  const only = params.only ? new Set(params.only) : null
  return Object.values(params.videos)
    .filter((v) => {
      if (only && !only.has(v.videoId)) return false
      if (!watched.has(v.videoId) || effectiveCategoryId(v) != null) return false
      if ((params.misses[v.videoId] ?? 0) >= MAX_MISSES && !only && !params.retryMissed) return false
      const s = params.suggestions[v.videoId]
      if (!s) return true
      return s.status === "pending" && s.targetId != null && !params.validTargets.has(s.targetId)
    })
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
}

export interface RunResult {
  ok: boolean
  /** videos the model answered for */
  suggested: number
  /** of those, how many it found no good category for */
  noFit: number
  /** candidates it couldn't get an answer for */
  missed: number
  message: string
}

export interface RunParams {
  config: AiConfig
  fetcher: Fetcher
  now: () => Date
  trigger: "sync" | "manual"
  /** restrict to these videos (manual "suggest for this one") */
  videoIds?: string[]
  limit?: number
  batchSize?: number
  /** optional description lookup (watch page); failures are ignored */
  fetchDescription?: (videoId: string) => Promise<string | null>
}

/**
 * Ask the model about uncategorized videos, in batches. Each batch is
 * written as soon as it returns, so an interrupted run keeps its progress
 * and the next run carries on where it stopped.
 */
export async function runSuggestions(kv: KV, params: RunParams): Promise<RunResult> {
  const { config } = params
  const problem = !config.enabled ? "AI suggestions are turned off." : configProblem(config)
  if (problem) return { ok: false, suggested: 0, noFit: 0, missed: 0, message: problem }

  const [videos, categories, subcategories, shards, suggestions, state] = await Promise.all([
    readVideos(kv),
    readCategories(kv),
    readSubcategories(kv),
    readEventShards(kv),
    readSuggestions(kv),
    readAiState(kv)
  ])
  const events = Object.values(shards).flatMap((s) => Object.values(s))
  const validTargets = validTargetIds(categories, subcategories)
  if (validTargets.size === 0) {
    return { ok: false, suggested: 0, noFit: 0, missed: 0, message: "Add a category first, then ask for suggestions." }
  }
  const limit = params.limit ?? (params.trigger === "sync" ? AUTO_RUN_LIMIT : MANUAL_RUN_LIMIT)
  const candidates = suggestionCandidates({
    videos,
    events,
    suggestions,
    validTargets,
    misses: state.misses,
    only: params.videoIds,
    retryMissed: params.trigger !== "sync"
  }).slice(0, limit)
  if (candidates.length === 0) {
    const message = "Nothing new to suggest: every watched video has a category or a suggestion."
    await patchAiState(kv, { lastMessage: message, lastError: null, finishedAt: params.now().toISOString() })
    return { ok: true, suggested: 0, noFit: 0, missed: 0, message }
  }

  const decision = isDecisionConfig(config)
  const targets = buildTargets(categories, subcategories, videos)
  const tree = decision ? buildDecisionTree(categories, subcategories, videos) : []
  // a decision model answers one video per request in well under a second;
  // batches here only set how often progress and results are saved
  const batchSize = params.batchSize ?? (decision ? 8 : isLocalUrl(config.baseUrl) ? 6 : 12)
  const misses = { ...state.misses }
  await patchAiState(kv, {
    running: true,
    trigger: params.trigger,
    startedAt: params.now().toISOString(),
    finishedAt: null,
    done: 0,
    total: candidates.length,
    lastError: null,
    lastMessage: ""
  })

  let suggested = 0
  let noFit = 0
  let missed = 0
  let lastError: string | null = null
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize)
    const withDescriptions = await Promise.all(
      batch.map(async (v) => {
        if (!config.includeDescriptions || !params.fetchDescription) return { ...v, description: null }
        try {
          return { ...v, description: await params.fetchDescription(v.videoId) }
        } catch {
          return { ...v, description: null }
        }
      })
    )
    const promptVideos = toPromptVideos(withDescriptions)
    let parsed: ReturnType<typeof parseSuggestions> = []
    try {
      if (decision) {
        parsed = await decideVideos(config, tree, withDescriptions, params.fetcher)
      } else {
        const text = await callModel(
          config,
          SYSTEM_PROMPT,
          buildUserPrompt(targets, promptVideos),
          responseSchema(targets, promptVideos),
          params.fetcher
        )
        parsed = parseSuggestions(text, targets, promptVideos)
      }
    } catch (e: any) {
      lastError = e instanceof AiError ? e.message : String(e?.message ?? e)
      // a config or connection problem won't fix itself mid-run
      if (e instanceof AiError && e.kind !== "parse" && e.kind !== "timeout") {
        await patchAiState(kv, { running: false, finishedAt: params.now().toISOString(), lastError, lastMessage: summary(suggested, noFit, missed + candidates.length - i, lastError), misses })
        return { ok: false, suggested, noFit, missed: missed + candidates.length - i, message: lastError }
      }
    }

    const nowIso = params.now().toISOString()
    const answered = new Set(parsed.map((p) => p.videoId))
    // re-read right before writing: the dashboard may have reviewed meanwhile
    const current = await readSuggestions(kv)
    for (const p of parsed) {
      const existing = current[p.videoId]
      if (existing && existing.status !== "pending") continue
      current[p.videoId] = {
        videoId: p.videoId,
        targetId: p.targetId,
        confidence: p.confidence,
        reason: p.reason,
        provider: config.provider,
        model: config.model.trim(),
        createdAt: nowIso,
        status: "pending"
      }
      suggested++
      if (p.targetId == null) noFit++
      delete misses[p.videoId]
    }
    for (const v of batch) {
      if (!answered.has(v.videoId)) {
        misses[v.videoId] = (misses[v.videoId] ?? 0) + 1
        missed++
      }
    }
    await kv.set({ [KEYS.aiSuggestions]: current })
    await patchAiState(kv, { done: Math.min(candidates.length, i + batch.length), misses })
  }

  const message = summary(suggested, noFit, missed, lastError)
  await patchAiState(kv, {
    running: false,
    finishedAt: params.now().toISOString(),
    lastMessage: message,
    lastError: suggested === 0 ? lastError : null,
    misses
  })
  return { ok: suggested > 0 || lastError == null, suggested, noFit, missed, message }
}

function summary(suggested: number, noFit: number, missed: number, error: string | null): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  const parts: string[] = []
  if (suggested > 0) parts.push(`${n(suggested - noFit, "suggestion", "suggestions")} ready to review`)
  if (noFit > 0) parts.push(`${n(noFit, "video", "videos")} with no good fit`)
  if (missed > 0) parts.push(`${n(missed, "video", "videos")} got no answer`)
  const text = parts.length ? parts.join(", ") + "." : "The model gave no usable suggestions."
  return error ? `${text} The last request failed: ${error}` : text
}

/* ------------------------------------------------------------------ */
/* review actions                                                      */
/* ------------------------------------------------------------------ */

/**
 * Approve pending suggestions as suggested: each becomes the video's manual
 * category. Skips suggestions with no target, stale targets, and videos that
 * were categorized some other way meanwhile. Returns how many were applied.
 */
export async function approveSuggestions(kv: KV, videoIds: string[], now: Date): Promise<number> {
  const [videos, suggestions, categories, subcategories] = await Promise.all([
    readVideos(kv),
    readSuggestions(kv),
    readCategories(kv),
    readSubcategories(kv)
  ])
  const valid = validTargetIds(categories, subcategories)
  const nowIso = now.toISOString()
  let applied = 0
  for (const id of videoIds) {
    const s = suggestions[id]
    const v = videos[id]
    if (!s || s.status !== "pending" || !v || s.targetId == null || !valid.has(s.targetId)) continue
    if (effectiveCategoryId(v) != null) continue
    videos[id] = { ...v, categoryOverride: s.targetId }
    suggestions[id] = { ...s, status: "accepted", reviewedAt: nowIso }
    applied++
  }
  if (applied > 0) {
    await kv.set({ [KEYS.videos]: videos, [KEYS.aiSuggestions]: suggestions })
    // rules skip overridden videos; this keeps rule hit counts honest
    await runRulesPass(kv, now)
  }
  return applied
}

/** Reject suggestions: the videos stay uncategorized and won't be asked about again. */
export async function dismissSuggestions(kv: KV, videoIds: string[], now: Date): Promise<number> {
  const suggestions = await readSuggestions(kv)
  const nowIso = now.toISOString()
  let changed = 0
  for (const id of videoIds) {
    const s = suggestions[id]
    if (!s || s.status !== "pending") continue
    suggestions[id] = { ...s, status: "dismissed", reviewedAt: nowIso }
    changed++
  }
  if (changed > 0) await kv.set({ [KEYS.aiSuggestions]: suggestions })
  return changed
}

/**
 * A manual pick settles any pending suggestion for that video: "accepted"
 * when it matches the suggestion, "changed" when the user chose otherwise.
 * Clearing a category (null) leaves the suggestion pending.
 */
export async function closeSuggestions(kv: KV, videoIds: string[], chosen: string | null, now: Date): Promise<void> {
  if (chosen == null || videoIds.length === 0) return
  const suggestions = await readSuggestions(kv)
  const nowIso = now.toISOString()
  let changed = false
  for (const id of videoIds) {
    const s = suggestions[id]
    if (!s || s.status !== "pending") continue
    suggestions[id] = { ...s, status: s.targetId === chosen ? "accepted" : "changed", reviewedAt: nowIso }
    changed = true
  }
  if (changed) await kv.set({ [KEYS.aiSuggestions]: suggestions })
}

/** How the model has done so far, from reviewed suggestions. */
export function reviewTally(suggestions: Record<string, AiSuggestion>): { accepted: number; changed: number; dismissed: number } {
  const t = { accepted: 0, changed: 0, dismissed: 0 }
  for (const s of Object.values(suggestions)) {
    if (s.status === "accepted") t.accepted++
    else if (s.status === "changed") t.changed++
    else if (s.status === "dismissed") t.dismissed++
  }
  return t
}
