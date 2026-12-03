/**
 * Settings → AI suggestions: connect a model the user chooses (local or
 * cloud, their own key), test it, and a short guide to running one locally.
 * Off by default; nothing is sent anywhere until it's switched on.
 */

import { useEffect, useRef, useState } from "react"
import type { LedgerData } from "../lib/data"
import { writeAiConfig } from "../lib/data"
import type { AiConfig, AiProviderId } from "../../core/types"
import { AI_PROVIDERS, configProblem, configProblemField, destinationOf, listModels, presetOf, testConnection } from "../../core/ai"
import { askForSuggestions, hasServerAccess, pageFetcher, requestServerAccess } from "../lib/aiclient"
import { useHashQuery } from "../lib/router"

export function AiSettings({ data, reload }: { data: LedgerData; reload: () => Promise<void> }) {
  const saved = data.aiConfig
  const [draft, setDraft] = useState<AiConfig>(saved)
  const [models, setModels] = useState<string[]>(presetOf(saved.provider).models ?? [])
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState<"" | "save" | "test" | "models">("")
  const [access, setAccess] = useState<boolean | null>(null)
  const sectionRef = useRef<HTMLElement>(null)
  const query = useHashQuery()

  // keep the form in step with storage, unless the user is mid-edit
  const dirty = JSON.stringify({ ...draft, updatedAt: null }) !== JSON.stringify({ ...saved, updatedAt: null })
  useEffect(() => {
    if (!dirty) setDraft(saved)
  }, [saved.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (query.section === "ai") sectionRef.current?.scrollIntoView({ block: "start" })
  }, [query.section])

  useEffect(() => {
    let live = true
    void hasServerAccess(saved.baseUrl).then((ok) => live && setAccess(ok))
    return () => { live = false }
  }, [saved.baseUrl, saved.updatedAt])

  const preset = presetOf(draft.provider)
  const problem = configProblem(draft)
  const showProblem = problem != null && (dirty || !saved.enabled)
  // the field the problem is about: marked invalid and pointed at the message
  const problemField = showProblem ? configProblemField(draft) : null
  const describedBy = (field: string, hint?: string) =>
    [hint, problemField === field ? "ai-problem" : null].filter(Boolean).join(" ") || undefined
  const invalid = (field: string) => (problemField === field ? true : undefined)
  const showKey = preset.needsKey || draft.provider === "custom"
  const dest = destinationOf(draft)
  const sent = `your category names, a few example titles you already filed, and each video’s title, channel and length${draft.includeDescriptions ? ", plus its description" : ""}.`
  const needsAccess = saved.enabled && access === false && !dirty && !status
  /** editing settles any earlier result, so it can't hide what's missing now */
  const set = (patch: Partial<AiConfig>) => {
    setStatus("")
    setDraft((d) => ({ ...d, ...patch }))
  }
  /** a new message, announced even when it repeats the last one */
  const announce = (message: string) => {
    setStatus("")
    requestAnimationFrame(() => setStatus(message))
  }

  const chooseProvider = (id: AiProviderId) => {
    const next = presetOf(id)
    setModels([])
    setStatus("")
    set({ provider: id, baseUrl: next.baseUrl, model: next.defaultModel, apiKey: id === draft.provider ? draft.apiKey : "" })
    setModels(next.models ?? [])
  }

  /** every network action asks for host access first, inside the click */
  const withAccess = (action: "save" | "test" | "models", run: () => Promise<void>) => {
    const granted = requestServerAccess(draft.baseUrl)
    setBusy(action)
    setStatus("")
    void (async () => {
      try {
        if (!(await granted)) {
          setStatus("YT Ledger needs your permission to contact that server. Click again and choose Allow.")
          return
        }
        setAccess(true)
        await run()
      } catch (e: any) {
        setStatus(e?.message ?? String(e))
      } finally {
        setBusy("")
      }
    })()
  }

  const save = (enabled: boolean) => {
    const next = { ...draft, enabled }
    if (!enabled) {
      setBusy("save")
      void writeAiConfig(next).then(async () => {
        setDraft(next)
        setStatus("AI suggestions are turned off. Nothing is sent anywhere.")
        setBusy("")
        await reload()
      })
      return
    }
    withAccess("save", async () => {
      await writeAiConfig(next)
      setDraft(next)
      await reload()
      setStatus("Saved. Asking your model about uncategorized videos… Review them on the Review page.")
      const res = await askForSuggestions()
      setStatus(res.message)
      await reload()
    })
  }

  const test = () =>
    withAccess("test", async () => {
      setStatus(`Asking ${draft.model}…`)
      setStatus(await testConnection(draft, pageFetcher))
    })

  const loadModels = () => {
    // decision servers have a fixed set; nothing to ask
    if (preset.models) {
      setModels([...preset.models])
      announce(`${preset.label} offers ${preset.models.join(", ")}. Pick one in the Model name field.`)
      return
    }
    withAccess("models", async () => {
      const list = await listModels(draft, pageFetcher)
      setModels(list)
      if (list.length && !list.includes(draft.model.trim())) setDraft((d) => ({ ...d, model: list[0] }))
      announce(list.length ? `Found ${list.length} models. Pick one in the Model name field.` : "The server listed no models.")
    })
  }

  return (
    <section className="card" aria-labelledby="ai-title" ref={sectionRef} id="ai-settings">
      <div className="section-head">
        <div>
          <h2 id="ai-title">AI suggestions</h2>
          <p className="section-note">
            Optional. Connect a model you choose and it suggests a category for each video that has none.
            Suggestions wait on the <a href="#/review">Review</a> page; nothing is categorized until you approve it.
          </p>
          <p className="section-note">
            <strong>Decision models</strong> (Clef, Laya, Jev) are made for this: they pick from your own categories and
            say how likely each one is, in under a second per video. <strong>Language models</strong> (Llama, Gemma,
            Claude, GPT) write their answer and also explain it, but are slower.
          </p>
        </div>
      </div>

      <div className="ai-form">
        <div className="field-row">
          <label className="field">
            Model provider
            <select value={draft.provider} aria-describedby="ai-provider-hint" onChange={(e) => chooseProvider(e.target.value as AiProviderId)}>
              <optgroup label="Decision models">
                {AI_PROVIDERS.filter((p) => p.kind === "decision").map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </optgroup>
              <optgroup label="Language models">
                {AI_PROVIDERS.filter((p) => p.kind === "language").map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </optgroup>
            </select>
          </label>
          <label className="field">
            Server address
            <input type="text" aria-describedby={describedBy("baseUrl", "ai-provider-hint")} aria-invalid={invalid("baseUrl")} value={draft.baseUrl} placeholder="https://…/v1" spellCheck={false} onChange={(e) => set({ baseUrl: e.target.value })} />
          </label>
        </div>
        <p className="ai-note ai-hint" id="ai-provider-hint">{preset.hint}</p>

        <div className="ai-model-row">
          <label className="field">
            Model name
            <input type="text" list="ai-model-options" aria-describedby={describedBy("model")} aria-invalid={invalid("model")} value={draft.model} placeholder="e.g. llama3.2:3b" spellCheck={false} onChange={(e) => set({ model: e.target.value })} />
            <datalist id="ai-model-options">
              {models.map((m) => <option key={m} value={m} />)}
            </datalist>
          </label>
          <button type="button" className="btn" disabled={busy !== "" || !draft.baseUrl.trim()} onClick={loadModels}>
            {busy === "models" ? "Loading…" : "Load models"}
          </button>
        </div>

        {preset.needsAccount ? (
          <div className="field">
            <label htmlFor="ai-account">Cloudflare account ID</label>
            <input
              id="ai-account"
              type="text"
              value={draft.accountId}
              placeholder="32 letters and digits"
              spellCheck={false}
              autoComplete="off"
              aria-describedby={describedBy("accountId", "ai-account-hint")}
              aria-invalid={invalid("accountId")}
              onChange={(e) => set({ accountId: e.target.value })}
            />
            <span className="field-hint" id="ai-account-hint">
              On your Cloudflare dashboard’s home page under Account details, or in the address bar right after dash.cloudflare.com/.
            </span>
          </div>
        ) : null}

        {showKey ? (
          <div className="field">
            <label htmlFor="ai-key">API key</label>
            <input
              id="ai-key"
              type="password"
              autoComplete="off"
              value={draft.apiKey}
              spellCheck={false}
              aria-invalid={invalid("apiKey")}
              aria-describedby={describedBy("apiKey", "ai-key-hint")}
              onChange={(e) => set({ apiKey: e.target.value })}
            />
            <span className="field-hint" id="ai-key-hint">
              {preset.keyUrl ? (
                <span className="field-hint-line">
                  <a href={preset.keyUrl} target="_blank" rel="noreferrer">
                    {preset.id === "clef" ? "Create an API token with Workers AI access" : "Get a key"}
                  </a>
                  , then paste it here.
                </span>
              ) : preset.needsKey ? null : (
                <span className="field-hint-line">Only if your server needs one.</span>
              )}
              <span className="field-hint-line">Stored only in this browser profile, never included in backups.</span>
            </span>
          </div>
        ) : null}

        <div style={{ display: "grid", gap: 12 }}>
          <label className="check">
            <input type="checkbox" checked={draft.autoSuggest} onChange={(e) => set({ autoSuggest: e.target.checked })} />
            Suggest automatically after each sync
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.includeDescriptions} onChange={(e) => set({ includeDescriptions: e.target.checked })} />
            Include video descriptions (read from each video’s YouTube page)
          </label>
        </div>

        <p className="ai-note">
          {dest.local
            ? `Sent to the model: ${sent} It stays on your computer.`
            : `Sent to ${dest.name}${showKey ? " under your account" : ""}: ${sent}`}
        </p>

        <div className="row" style={{ gap: 8 }}>
          {saved.enabled ? (
            <>
              <button type="button" className="btn btn-primary" disabled={busy !== "" || problem != null || !dirty} onClick={() => save(true)}>
                {busy === "save" ? "Saving…" : "Save changes"}
              </button>
              <button type="button" className="btn" disabled={busy !== "" || problem != null} onClick={test}>
                {busy === "test" ? "Testing…" : "Test connection"}
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy !== ""} onClick={() => save(false)}>Turn off</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary" disabled={busy !== "" || problem != null} onClick={() => save(true)}>
                {busy === "save" ? "Turning on…" : "Turn on AI suggestions"}
              </button>
              <button type="button" className="btn" disabled={busy !== "" || problem != null} onClick={test}>
                {busy === "test" ? "Testing…" : "Test connection"}
              </button>
            </>
          )}
        </div>
        {showProblem ? <p className="ai-problem" id="ai-problem">{problem}</p> : null}
        {needsAccess ? <p className="ai-problem">YT Ledger needs your permission to contact this server. Click Test connection to allow it.</p> : null}
        <div className="status" role="status" aria-live="polite">{status}</div>
      </div>

      <ClefGuide />
      <LocalModelGuide />
    </section>
  )
}

/** Clef in four steps. */
function ClefGuide() {
  return (
    <details className="ai-guide">
      <summary>Set up Cloudflare Clef</summary>
      <p>
        Clef is a decision model on Cloudflare Workers AI. It files a video in under a second. At Cloudflare’s
        current prices that costs about 2 to 4 cents per 100 videos, billed to your own Cloudflare account beyond
        Workers AI’s free daily allowance. Cloudflare lists Clef as keeping no request data.
      </p>
      <ol>
        <li>
          <strong>Sign in</strong> at <a href="https://dash.cloudflare.com" target="_blank" rel="noreferrer">dash.cloudflare.com</a>. A free account works.
          Copy your <em>Account ID</em> from the home page’s Account details.
        </li>
        <li>
          <strong>Create an API token</strong> under <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer">My Profile → API Tokens</a>:
          start from the <em>Workers AI</em> template, or give a custom token <em>Account → Workers AI → Read</em> and <em>Edit</em>.
        </li>
        <li>
          <strong>Connect it here.</strong> Choose <em>Cloudflare Clef</em>, paste the account ID and the token, then <em>Test connection</em>.
        </li>
      </ol>
      <p>
        <code>clef</code> is the most accurate. <code>clef-flash</code> is smaller and faster; <code>clef-omni</code> more often
        stops at the top-level category when it isn’t sure of the subcategory.
      </p>
    </details>
  )
}

/** The short "run a model on your laptop" guide (the full one is docs/local-models.md). */
function LocalModelGuide() {
  return (
    <details className="ai-guide">
      <summary>Run a model on your own computer</summary>
      <p>
        A model on your own computer needs no account or key and keeps everything on your computer. There are two
        kinds to choose from.
      </p>
      <h3 className="ai-guide-h">Laya: a decision model, fastest</h3>
      <p>
        Laya usually answers in under half a second per video and needs Python 3.10 or later. It handles clear-cut
        categories well, but is less reliable than Clef or a larger language model when your categories overlap.
      </p>
      <ol>
        <li>
          <strong>Install it</strong> (with <a href="https://docs.astral.sh/uv/" target="_blank" rel="noreferrer">uv</a>, or <code>pip install "laya[serve]"</code> in a virtual environment):
          <pre>uv tool install "laya[serve]"</pre>
        </li>
        <li>
          <strong>Start the server.</strong> The first start downloads about 1 GB.
          <pre>LAYA_HOST=127.0.0.1 LAYA_MODELS=english laya-serve</pre>
          <p className="ai-guide-os">Windows (PowerShell):</p>
          <pre>$env:LAYA_HOST="127.0.0.1"; $env:LAYA_MODELS="english"; laya-serve</pre>
        </li>
        <li>
          <strong>Connect it here.</strong> Choose <em>Laya (on this computer)</em>, then <em>Test connection</em>.
        </li>
      </ol>
      <h3 className="ai-guide-h">Ollama: a language model</h3>
      <p>
        Slower (seconds per video), but larger models read nuance better and explain each suggestion. Any laptop
        from the last few years with 8 GB of memory can run a small one.
      </p>
      <ol>
        <li>
          <strong>Install Ollama</strong> from <a href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com/download</a> (macOS, Windows or Linux).
        </li>
        <li>
          <strong>Download a model.</strong> In a terminal:
          <pre>ollama pull llama3.2:3b</pre>
          <table>
            <thead><tr><th>Model</th><th className="num">Download</th><th>Good for</th></tr></thead>
            <tbody>
              <tr><td><code>llama3.2:3b</code></td><td className="num">2 GB</td><td>8 GB laptops; fast, decent</td></tr>
              <tr><td><code>qwen3:4b</code></td><td className="num">2.5 GB</td><td>8 GB laptops; follows instructions well</td></tr>
              <tr><td><code>gemma3:4b</code></td><td className="num">3.3 GB</td><td>8–16 GB laptops; better at nuance</td></tr>
              <tr><td><code>gemma3:12b</code></td><td className="num">8 GB</td><td>16 GB+ laptops; noticeably more accurate</td></tr>
            </tbody>
          </table>
        </li>
        <li>
          <strong>Let the browser talk to it.</strong> Ollama only answers web pages it trusts, so allow browser extensions, then restart Ollama.
          <p className="ai-guide-os">macOS:</p>
          <pre>launchctl setenv OLLAMA_ORIGINS "chrome-extension://*,moz-extension://*"</pre>
          <p className="ai-guide-os">Windows (then quit Ollama from the tray and start it again):</p>
          <pre>setx OLLAMA_ORIGINS "chrome-extension://*,moz-extension://*"</pre>
          <p className="ai-guide-os">Linux (systemd):</p>
          <pre>sudo systemctl edit ollama   # add under [Service]:{"\n"}Environment="OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*"{"\n"}sudo systemctl restart ollama</pre>
        </li>
        <li>
          <strong>Connect it here.</strong> Choose <em>Ollama (on this computer)</em>, click <em>Load models</em>, pick yours, then <em>Test connection</em>.
        </li>
      </ol>
      <p>
        Prefer an app? <a href="https://lmstudio.ai" target="_blank" rel="noreferrer">LM Studio</a> works too: download a model, open the Developer tab,
        start the server with <em>Enable CORS</em> on, and choose <em>LM Studio</em> above. If suggestions look poor, try a bigger model, or add a few
        example videos to each category by hand first: the model learns from how you’ve filed things.
      </p>
    </details>
  )
}
