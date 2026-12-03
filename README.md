# YT Ledger

**An expense manager for your YouTube watch time.** Categorize what you watch, see where the hours go, and set budgets YouTube itself will respect.

![YT Ledger overview, dark theme](docs/screenshots/after/overview.png)

<p align="center">
  <img src="docs/screenshots/after-light/overview-drilldown.png" alt="Category drill-down, light theme" width="49%">
  <img src="docs/screenshots/after/ledger.png" alt="Ledger view" width="49%">
</p>

## Why

Expense trackers work because they make spending visible: every transaction lands in a category, and the totals tell you something you didn't want to hear. YT Ledger does the same for YouTube. Each video in your watch history becomes a ledger entry, and each category sits on a value ladder from *brain rot* (0) to *courses & lectures* (5). It's not about watching less. It's about knowing what the time actually went to.

YT Ledger is a browser extension for Chrome and other Chromium browsers, and for Firefox (Manifest V3, built with [Plasmo](https://www.plasmo.com/)). Everything stays in your browser.

## Features

- **A value ladder you can shape.** Eight editable default categories, with value derived from their position. Search, create, rename, recolor, reorder by dragging, or archive categories and subcategories directly while categorizing.
- **Subcategories.** Editable subcategories under every category (e.g. *Practical how-tos › Coding*), with sensible defaults. Charts show top-level categories and drill down in place.
- **Auto-categorization rules.** Match by exact channel, channel substring, title keywords, title regex, Shorts and maximum duration. Rules run in priority order (first match wins) and can target a category or a subcategory. Test a rule against your history before saving. Manual categorization always wins over rules.
- **Ledger.** Every watch event grouped by day, with search, category/subcategory filters, an "uncategorized only" review queue, inline categorization, and bulk edits.
- **Overview and Insights.** Estimated watch time per range (today, 7, 30, 90 days, all), a daily chart, low-value share, channel rankings, weekday patterns and rule suggestions.
- **Weekly budgets.** Hours per week per category (subcategory time rolls up into its parent), with three enforcement modes on youtube.com:
  - **Off:** track only, no changes to YouTube.
  - **Gentle:** over-budget videos get an outline and an "over budget" chip, plus a dismissible banner on the watch page.
  - **Strict:** over-budget thumbnails and titles are hidden behind a placeholder (click to reveal), and watch pages show an interstitial with a "Watch anyway" option.
  Uncategorized videos are never blocked.
- **AI suggestions (optional, off by default).** Connect a model you choose and it suggests a category for each uncategorized video from its title, channel, length and, optionally, description.
  - **Decision models**, built for picking from a list: [Cloudflare Clef](https://blog.cloudflare.com/clef-decision-models/) on Workers AI (billed to your Cloudflare account), [Laya](https://laya.convaiinnovations.com/) on your own computer, or [Typesafe Jev](https://docs.typesafe.ai/introduction). They return a probability for each of your categories in well under a second per video.
  - **Language models**: [Ollama](https://ollama.com) or LM Studio on your own computer, or your own key for OpenAI, Anthropic (Claude), Google (Gemini), OpenRouter or any OpenAI-compatible server.

  Suggestions are only pencilled in: they wait on the **Review** page and count as uncategorized until you approve, change or dismiss them. See [docs/local-models.md](docs/local-models.md) to choose and set up a model.
- **Background sync.** Any YouTube visit triggers a sync (at most every couple of minutes) with a 14-day lookback. A manual **Sync now** lets you choose a shorter or longer lookback.
- **Retention.** History is kept for one year by default; configurable.
- **Export and import.** CSV export, JSON backup and restore (file or pasted JSON), and a full data wipe.
- **Onboarding.** A first-run wizard for categories, starter rules and budgets. If you skip it, mild defaults apply.
- **Light and dark themes** that follow your system setting.

## Privacy

YT Ledger has no server, account, analytics or telemetry. Your data never leaves your browser unless you turn on AI suggestions.

- All data lives in `chrome.storage.local` on your machine.
- Without AI suggestions, the only network requests go to `youtube.com`, as your own signed-in session, to read your history page and to look up missing video durations from public watch pages.
- **AI suggestions are opt-in.** When you turn them on, YT Ledger sends your category names, a few titles you already filed, and each uncategorized video's title, channel, length and (if you allow it) description to the model server you chose. With a local model (Laya, Ollama, LM Studio) that is your own computer. With a cloud provider (Cloudflare, Typesafe, OpenAI, Anthropic, Google, OpenRouter) it goes to that provider under your account and its terms. Watch dates, times and budgets are never sent. Your API key stays in this browser profile and is never included in backups.

Permissions requested in the manifest:

| Permission | Why |
|---|---|
| `storage` | Save your ledger, categories, rules, budgets and settings locally. |
| `unlimitedStorage` | A year of watch history can exceed the default local storage quota. |
| `scripting` | Register the page-context script that reads YouTube's own history data. |
| Host access: `*://*.youtube.com/*` | Read your watch history, look up video durations, and show budget overlays. |
| Optional host access: `*://*/*` | Requested only for the one model server you set up for AI suggestions (for example `http://localhost/*`), when you click **Load models**, **Test connection** or **Turn on AI suggestions**. Never requested otherwise. |

Both browsers let you switch off an extension's access to a site after installing it. If YouTube access is off, nothing syncs and no overlays appear, so the dashboard shows an **Allow YouTube access** button. On Firefox the add-on also declares that it collects no data.

## Install

### From a store (easiest)

- **Chrome / Brave / Edge**: [YT Ledger on the Chrome Web Store](https://chromewebstore.google.com/detail/ebijfodalkiphkomfjnonjpdfjdfihfo)
- **Firefox (128 or later)**: [YT Ledger on Firefox Add-ons](https://addons.mozilla.org/addon/yt-ledger/)

### From a release: Chrome, Brave, Edge

1. Download `yt-ledger-v<version>.zip` from the [latest release](https://github.com/sankalpmukim/yt-history-poc/releases/latest) and unzip it.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Click the YT Ledger toolbar icon to open the dashboard, then visit YouTube once while signed in to run the first sync.

### From a release: Firefox (128 or later)

1. Download `yt-ledger-v<version>-firefox.zip` from the [latest release](https://github.com/sankalpmukim/yt-history-poc/releases/latest).
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick the zip (or the `manifest.json` inside it once unzipped).
3. Click the YT Ledger toolbar icon to open the dashboard, then visit YouTube once while signed in to run the first sync.

Regular Firefox only keeps add-ons that Mozilla has signed, so a temporary add-on is removed when Firefox restarts. To keep it installed, use Firefox Developer Edition, Nightly or ESR with `xpinstall.signatures.required` set to `false` in `about:config` and install the zip from `about:addons` → ⚙ → **Install Add-on From File…** (rename it to `.xpi` if the file picker greys it out).

The store listings are the recommended install path; the manual steps below always work too.

### From source

Requires Node.js and [pnpm](https://pnpm.io/).

```sh
git clone https://github.com/sankalpmukim/yt-history-poc.git
cd yt-history-poc
pnpm install
pnpm build          # → build/chrome-mv3-prod (load this folder unpacked)
pnpm build:firefox  # → build/firefox-mv3-prod (load its manifest.json in about:debugging)
```

## Development

```sh
pnpm dev            # development build with live reload → build/chrome-mv3-dev
pnpm dev:firefox    # same for Firefox → build/firefox-mv3-dev
pnpm build          # production build → build/chrome-mv3-prod
pnpm build:firefox  # production build → build/firefox-mv3-prod
pnpm package        # production zip → build/chrome-mv3-prod.zip
pnpm package:firefox  # production zip → build/firefox-mv3-prod.zip
pnpm test           # unit tests (node:test)
pnpm e2e            # Playwright end-to-end tests: throwaway Chromium profile, plus Firefox if installed
pnpm e2e:firefox    # only the Firefox projects
pnpm qa:seed        # regenerate the test fixtures in fixtures/
```

Project layout:

```
background.ts        background (service worker in Chrome, event page in Firefox): single writer for storage, sync coordinator, duration resolver
contents/            content scripts on youtube.com
  history-sync.ts      isolated-world script: talks to the page script, forwards results
  history-main.ts      page-context script: reads your history page's own data
  budget-guard.ts      Gentle / Strict budget overlays
core/                pure, unit-tested logic: merge, rules, aggregation, budgets, insights, retention, import/export
tabs/                the dashboard (React): Overview, Ledger, Rules, Categories, Insights, Budgets, Settings, onboarding
e2e/                 Playwright specs        fixtures/  deterministic test data
qa/                  QA checklist and docs   docs/      design plan and screenshots
```

See [`qa/README.md`](qa/README.md) for how testing works, and [`docs/PLAN.md`](docs/PLAN.md) for the original design.

## How it works

YouTube has no public API for watch history, so YT Ledger reads it the same way your browser displays it:

1. When you visit any YouTube page, a content script asks the service worker for a sync. If no history tab is open, the worker opens `youtube.com/feed/history` in a background tab and closes it when the sync is done.
2. A page-context script reads the history page's own server-rendered data (`ytInitialData`), plus its continuation pages, within your signed-in session. It collects day-grouped entries going back over the lookback window.
3. The service worker merges the entries into the local ledger and counts rewatches as separate watch events. It then applies your rules and fills in missing durations from public watch pages.
4. Watch time is *estimated*: video duration × watched progress (from YouTube's progress bar) × number of watch events. YouTube only exposes day-level history, so times within a day are approximate.
5. If AI suggestions are on, the service worker then sends new uncategorized videos to your model in small batches and stores each answer as a pending suggestion. Approving one sets it as your manual category; until then it changes no totals, budgets or overlays.
6. The budget guard compares this week's time per category against your budgets and decorates matching YouTube items in Gentle or Strict mode.

## Limitations

- **Chrome/Chromium and Firefox 128+.** Tested in Brave, Chromium and Firefox; should work in Chrome, Edge and other Chromium browsers. Safari isn't supported.
- **Depends on YouTube's page structure.** The history data format is undocumented and changes over time. The parser is defensive, but a YouTube change can break syncing until the parser is updated.
- **Estimates, not exact time.** Watch time comes from duration × progress, and history is only day-granular.
- **Watch history must be on.** If YouTube watch history is paused for your account, there's nothing to read.
- **No toolbar popup.** The toolbar icon opens the full dashboard in a tab.

## Contributing

Issues and pull requests are welcome. Before opening a PR, run `pnpm test` and `pnpm build`, and run `pnpm e2e` if you changed the dashboard or overlays. Keep logic in `core/` pure and covered by unit tests.

## License

License: TBD. The bundled Source Serif 4 and Public Sans fonts are licensed under the SIL Open Font License 1.1 ([Source Serif 4](assets/fonts/OFL-SourceSerif4.txt), [Public Sans](assets/fonts/OFL-PublicSans.txt)).
