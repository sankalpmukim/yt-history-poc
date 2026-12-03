/**
 * Review: categories your AI model pencilled in, waiting for a decision.
 *
 * A suggestion never counts on its own. Until it's approved (or replaced by
 * the user's own pick) the video stays uncategorized in every total, budget
 * and overlay. Approving inks it in as a manual category.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import type { LedgerData } from "../lib/data"
import type { AiSuggestion } from "../../core/types"
import { ChromeKV } from "../../core/storage"
import { setVideoCategory, ensureChannelRule } from "../../core/assign"
import { approveSuggestions, dismissSuggestions, reviewQueue, reviewTally, suggestionCandidates } from "../../core/suggestions"
import { configProblem, presetOf } from "../../core/ai"
import { validTargetIds } from "../../core/taxonomy"
import { askForSuggestions } from "../lib/aiclient"
import { CONFIDENCE_LABEL, SuggestedChip, TaxonomyPicker, channelRuleTarget, fmtDur, plural } from "../lib/ui"

export function ReviewView({ data, reload }: { data: LedgerData; reload: () => Promise<void> }) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [pickerFor, setPickerFor] = useState<AiSuggestion | null>(null)
  const [status, setStatus] = useState("")
  const [asking, setAsking] = useState(false)
  // where focus goes once a row (or the bulk bar) it was on disappears
  const [focusAfter, setFocusAfter] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const validTargets = useMemo(() => validTargetIds(data.categories, data.subcategories), [data.categories, data.subcategories])
  const queue = useMemo(
    () => reviewQueue({ suggestions: data.aiSuggestions, videos: data.videos, validTargets }),
    [data.aiSuggestions, data.videos, validTargets]
  )
  const waiting = useMemo(
    () =>
      suggestionCandidates({
        videos: data.videos,
        events: data.events,
        suggestions: data.aiSuggestions,
        validTargets,
        misses: data.aiState.misses,
        retryMissed: true // the button below starts a manual run
      }).length,
    [data, validTargets]
  )
  const tally = reviewTally(data.aiSuggestions)
  const approvable = queue.filter((s) => s.targetId != null)
  const confident = approvable.filter((s) => s.confidence === "high")
  const selectedIds = [...selected].filter((id) => queue.some((s) => s.videoId === id))
  const config = data.aiConfig
  const ready = config.enabled && configProblem(config) == null
  const state = data.aiState
  const running = state.running || asking

  const kv = () => new ChromeKV()
  /** the first row left after `ids` are gone, else the queue heading */
  const nextFocus = (ids: string[]) => {
    const gone = new Set(ids)
    const at = queue.findIndex((s) => gone.has(s.videoId))
    const rest = queue.filter((s) => !gone.has(s.videoId))
    const next = rest[Math.min(Math.max(at, 0), rest.length - 1)]
    return next ? next.videoId : ""
  }
  const after = async (message: string, focus: string | null) => {
    setSelected(new Set())
    setStatus(message)
    await reload()
    setFocusAfter(focus)
  }
  const approve = async (ids: string[]) => {
    const focus = nextFocus(ids)
    const n = await approveSuggestions(kv(), ids, new Date())
    await after(n > 0 ? `Approved ${plural(n, "suggestion")}.` : "Nothing to approve there.", focus)
  }
  const dismiss = async (ids: string[]) => {
    const focus = nextFocus(ids)
    const n = await dismissSuggestions(kv(), ids, new Date())
    await after(n > 0 ? `Dismissed ${plural(n, "suggestion")}. Those videos stay uncategorized.` : "", focus)
  }
  const ask = async () => {
    setAsking(true)
    setStatus(`Asking ${config.model} about ${plural(Math.min(waiting, 300), "video")}…`)
    const res = await askForSuggestions()
    setAsking(false)
    setStatus(res.message)
    await reload()
    setFocusAfter("")
  }

  useEffect(() => {
    if (focusAfter == null) return
    const root = rootRef.current
    const target =
      (focusAfter && root?.querySelector<HTMLElement>(`tr[data-video="${CSS.escape(focusAfter)}"] .review-change`)) ||
      root?.querySelector<HTMLElement>("#review-queue-title") ||
      root?.querySelector<HTMLElement>(".review-empty") ||
      root?.querySelector<HTMLElement>("h1")
    target?.focus()
    setFocusAfter(null)
  }, [focusAfter, queue])
  const toggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }
  const allSelected = queue.length > 0 && queue.every((s) => selected.has(s.videoId))

  const pickerVideo = pickerFor ? data.videos[pickerFor.videoId] : null

  return (
    <div ref={rootRef}>
      <div className="page-head">
        <h1 tabIndex={-1}>Review</h1>
      </div>
      <p className="lede">
        Categories your AI model suggested. None count until you approve them: until then these videos stay
        uncategorized in your totals and budgets.
      </p>

      {!ready ? (
        <div className="empty">
          <p style={{ margin: "0 0 12px" }}>
            {config.enabled
              ? `AI suggestions need one more step: ${configProblem(config)}`
              : "AI suggestions are turned off. Connect a model you choose, on this computer or in the cloud, and it will suggest categories for videos without one."}
          </p>
          <a className="btn" href="#/settings?section=ai">Set up AI suggestions</a>
        </div>
      ) : (
        <div className="review-tools" role="group" aria-label="Suggestion runs">
          <div className="review-run">
            {running ? (
              <span className="review-progress" aria-live="off">
                Asking {config.model}… {state.total > 0 ? <><strong>{state.done}</strong> of <strong>{state.total}</strong> videos</> : null}
              </span>
            ) : waiting > 0 ? (
              <button type="button" className={"btn" + (queue.length === 0 ? " btn-primary" : "")} onClick={() => void ask()}>
                Suggest categories for {plural(waiting, "video")}
              </button>
            ) : (
              <span className="review-progress">Every watched video has a category or a suggestion.</span>
            )}
            <span className="status" role="status" aria-live="polite">{status || (!running && state.lastError ? state.lastError : "")}</span>
          </div>
          <p className="section-note">
            Using {presetOf(config.provider).label.replace(/ \(.*\)$/, "")} ({config.model}). <a href="#/settings?section=ai">Change model</a>
          </p>
        </div>
      )}

      {queue.length > 0 ? (
        <section className="card" aria-labelledby="review-queue-title">
          <div className="section-head">
            <div>
              <h2 id="review-queue-title" tabIndex={-1}>{plural(queue.length, "suggestion")} to review</h2>
              <p className="section-note">Approve to keep the category, Change to pick another, or Dismiss to leave the video uncategorized.</p>
            </div>
            {confident.length > 0 ? (
              <button type="button" className="btn btn-primary" onClick={() => void approve(confident.map((s) => s.videoId))}>
                Approve the {plural(confident.length, "confident one", "confident ones")}
              </button>
            ) : null}
          </div>

          {selectedIds.length > 0 ? (
            <div className="bulkbar" role="region" aria-label="Selected suggestions">
              <span className="bulkbar-count">{plural(selectedIds.length, "suggestion")} selected</span>
              <button type="button" className="btn btn-sm" onClick={() => void approve(selectedIds)}>Approve selected</button>
              <button type="button" className="btn btn-sm" onClick={() => void dismiss(selectedIds)}>Dismiss selected</button>
              <button type="button" className="btn btn-sm btn-quiet" onClick={() => setSelected(new Set())}>Clear selection</button>
            </div>
          ) : null}

          <div className="tablewrap">
            <table className="ledger review-table">
              <thead>
                <tr>
                  <th className="col-check">
                    <input
                      type="checkbox"
                      aria-label="Select every suggestion"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(queue.map((s) => s.videoId)))}
                    />
                  </th>
                  <th className="col-cat">Suggestion</th>
                  <th>Video</th>
                  <th className="col-actions"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {queue.map((s) => {
                  const v = data.videos[s.videoId]
                  const title = v.title || v.videoId
                  return (
                    <tr key={s.videoId} className="review-row" data-video={s.videoId}>
                      <td className="col-check">
                        <input type="checkbox" aria-label={`Select ${title}`} checked={selected.has(s.videoId)} onChange={() => toggle(s.videoId)} />
                      </td>
                      <td className="col-cat">
                        <SuggestedChip targetId={s.targetId} categories={data.categories} subcategories={data.subcategories} />
                        {s.targetId != null ? <div className="review-conf">{CONFIDENCE_LABEL[s.confidence]}</div> : null}
                      </td>
                      <td className="title-cell">
                        <a href={v.url} target="_blank" rel="noreferrer" title={title}>{title}</a>
                        <div className="item-sub">{[v.channel, v.durationSec != null ? fmtDur(v.durationSec) : null].filter(Boolean).join(", ")}</div>
                        {s.reason ? <div className="review-reason">{s.reason}</div> : null}
                      </td>
                      <td className="col-actions">
                        {s.targetId != null ? (
                          <button type="button" className="btn btn-sm" aria-label={`Approve suggestion for ${title}`} onClick={() => void approve([s.videoId])}>Approve</button>
                        ) : (
                          <span className="btn btn-sm review-slot" aria-hidden="true">Approve</span>
                        )}
                        <button type="button" className="btn btn-sm btn-quiet review-change" aria-label={`Change suggestion for ${title}`} onClick={() => setPickerFor(s)}>
                          {s.targetId != null ? "Change…" : "Choose…"}
                        </button>
                        <button type="button" className="btn btn-sm btn-quiet" aria-label={`Dismiss suggestion for ${title}`} onClick={() => void dismiss([s.videoId])}>Dismiss</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : ready && !running ? (
        <p className="empty review-empty" tabIndex={-1}>
          {approvable.length === 0 && tally.accepted + tally.changed + tally.dismissed > 0
            ? "You’re all caught up."
            : "No suggestions waiting."}{" "}
          {waiting > 0 ? `${plural(waiting, "uncategorized video")} ${waiting === 1 ? "is" : "are"} waiting for suggestions.` : "New videos get suggestions after each sync."}
        </p>
      ) : null}

      {tally.accepted + tally.changed > 0 ? (
        <p className="review-tally">
          So far you approved {plural(tally.accepted, "suggestion")} as suggested and changed {tally.changed}
          {tally.dismissed > 0 ? `; ${tally.dismissed} dismissed` : ""}.
        </p>
      ) : null}

      {pickerFor && pickerVideo ? (
        <TaxonomyPicker
          title="Choose a category"
          contextLine={
            <>
              {pickerVideo.title}
              <br />
              {pickerVideo.channel || "Unknown channel"}
              {pickerFor.reason ? <><br /><i>Model’s reason: {pickerFor.reason}</i></> : null}
            </>
          }
          categories={data.categories}
          subcategories={data.subcategories}
          current={pickerFor.targetId}
          canClear={false}
          channel={pickerVideo.channel || undefined}
          channelRuleCategoryId={channelRuleTarget(data.rules, pickerVideo.channel)}
          reload={reload}
          onChoose={async (choice) => {
            if (!choice.categoryId) return
            const k = kv()
            // a manual pick settles the suggestion (accepted if it matches)
            await setVideoCategory(k, pickerVideo.videoId, choice.categoryId, new Date())
            if (choice.alsoChannelRule && pickerVideo.channel) {
              await ensureChannelRule(k, pickerVideo.channel, choice.categoryId, new Date())
            }
            const focus = nextFocus([pickerFor.videoId])
            setPickerFor(null)
            await after("Saved.", focus)
          }}
          onClose={() => setPickerFor(null)}
        />
      ) : null}
    </div>
  )
}
