/**
 * AI suggestions: the pencilled-in middle state and the review queue.
 * Suggestions are seeded straight into storage (no model is called), so this
 * covers what the user sees and what each review action writes.
 */
import { test, expect } from "./fixtures"

async function seedSuggestions(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(async () => {
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    const nowIso = d.toISOString()
    const bag = await chrome.storage.local.get(["yl.v2.videos", `yl.v2.events.${today.slice(0, 7)}`])
    const videos = (bag["yl.v2.videos"] ?? {}) as Record<string, unknown>
    const events = (bag[`yl.v2.events.${today.slice(0, 7)}`] ?? {}) as Record<string, unknown>
    const add = (id: string, title: string, channel: string) => {
      videos[id] = {
        videoId: id, title, channel, url: `https://www.youtube.com/watch?v=${id}`,
        durationSec: 600, durationSource: "overlay", isShort: false,
        categoryOverride: null, autoCategoryId: null, appliedRuleId: null,
        firstSeenAt: nowIso, lastSeenAt: nowIso
      }
      events[`${id}|${today}`] = { key: `${id}|${today}`, videoId: id, watchedOn: today, progressPct: null, progressAvgPct: null, occurrences: 1, firstSeenAt: nowIso, lastSeenAt: nowIso }
    }
    add("aiU1", "Rust traits explained for beginners", "Code Corner")
    add("aiU2", "Weeknight risotto in one pot", "Kitchen Basics")
    add("aiU3", "Untitled vlog 47", "Somebody")
    const suggestion = (videoId: string, targetId: string | null, confidence: string, reason: string) => ({
      videoId, targetId, confidence, reason, provider: "ollama", model: "llama3.2:3b", createdAt: nowIso, status: "pending"
    })
    await chrome.storage.local.set({
      "yl.v2.videos": videos,
      [`yl.v2.events.${today.slice(0, 7)}`]: events,
      "yl.v2.aiConfig": {
        enabled: true, autoSuggest: true, includeDescriptions: true, provider: "ollama",
        baseUrl: "http://localhost:11434", model: "llama3.2:3b", apiKey: "", updatedAt: nowIso
      },
      "yl.v2.aiSuggestions": {
        aiU1: suggestion("aiU1", "practical-coding", "high", "A programming tutorial."),
        aiU2: suggestion("aiU2", "news-world", "low", "Unclear, maybe news."),
        aiU3: suggestion("aiU3", null, "low", "Nothing in the title points anywhere.")
      }
    })
  })
}

test("AI suggestions stay pencilled in until reviewed: approve, change, dismiss", async ({ ledger }) => {
  const { page, seed } = ledger
  await seed()
  await seedSuggestions(page)

  // the nav counts what's waiting for review
  await expect(page.getByRole("link", { name: /Review.*3 AI suggestions to review/ })).toBeVisible()

  // Ledger: a suggestion shows pencilled in, and the video still counts as uncategorized
  await page.getByRole("link", { name: /^Ledger/ }).click()
  const rustRow = page.getByRole("row").filter({ hasText: "Rust traits explained" })
  await expect(rustRow.locator("button.chip.suggested")).toHaveText("Suggested: Practical how-tos › Coding")
  await expect(page.getByRole("link", { name: /Ledger.*3 without a category/ })).toBeVisible()
  await expect(page.getByRole("row").filter({ hasText: "Untitled vlog 47" }).locator("button.chip")).toHaveText("Uncategorized")

  // Review page
  await page.getByRole("link", { name: /^Review/ }).click()
  await expect(page.getByRole("heading", { name: "Review", level: 1 })).toBeVisible()
  await expect(page.getByRole("heading", { name: "3 suggestions to review" })).toBeVisible()
  await expect(page.locator("tr.review-row")).toHaveCount(3)
  // confident first, no-fit last
  await expect(page.locator("tr.review-row").first()).toContainText("Rust traits explained")
  await expect(page.locator("tr.review-row").last()).toContainText("No good fit")
  await expect(page.getByText("Every watched video has a category or a suggestion.")).toBeVisible()

  await page.getByRole("button", { name: "Approve the 1 confident one" }).click()
  await expect(page.getByText("Approved 1 suggestion.")).toBeVisible()
  await expect(page.locator("tr.review-row")).toHaveCount(2)

  // change: the picker opens on the suggested category; pick another
  await page.getByRole("button", { name: "Change suggestion for Weeknight risotto in one pot" }).click()
  await expect(page.getByRole("option", { name: "🌍 News & updates › World news" })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("combobox", { name: "Search categories and subcategories" }).fill("Cooking")
  await page.getByRole("option", { name: "🍳 Practical how-tos › Cooking" }).click()
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(page.locator("tr.review-row")).toHaveCount(1)

  await expect(page.getByRole("button", { name: "Approve suggestion for Untitled vlog 47" })).toHaveCount(0)
  await page.getByRole("button", { name: "Dismiss suggestion for Untitled vlog 47" }).click()
  await expect(page.locator("tr.review-row")).toHaveCount(0)
  await expect(page.getByText("You’re all caught up.")).toBeVisible()
  await expect(page.getByText("So far you approved 1 suggestion as suggested and changed 1; 1 dismissed.")).toBeVisible()
  await expect(page.getByRole("link", { name: /^Review$/ })).toBeVisible()

  const stored = await page.evaluate(async () => {
    const bag = await chrome.storage.local.get(["yl.v2.videos", "yl.v2.aiSuggestions"])
    const v = bag["yl.v2.videos"] as Record<string, { categoryOverride: string | null }>
    const s = bag["yl.v2.aiSuggestions"] as Record<string, { status: string }>
    return {
      overrides: [v.aiU1.categoryOverride, v.aiU2.categoryOverride, v.aiU3.categoryOverride],
      statuses: [s.aiU1.status, s.aiU2.status, s.aiU3.status]
    }
  })
  expect(stored).toEqual({
    overrides: ["practical-coding", "practical-cooking", null],
    statuses: ["accepted", "changed", "dismissed"]
  })

  // Ledger now shows the approved categories inked in
  await page.getByRole("link", { name: /^Ledger/ }).click()
  await expect(rustRow.locator("button.chip")).toHaveText("Practical how-tos › Coding")
  await expect(rustRow.locator("button.chip.suggested")).toHaveCount(0)
  await expect(page.getByRole("link", { name: /Ledger.*1 without a category/ })).toBeVisible()
})

test("Approving from the Ledger picker settles the suggestion", async ({ ledger }) => {
  const { page, seed } = ledger
  await seed()
  await seedSuggestions(page)
  await page.getByRole("link", { name: /^Ledger/ }).click()
  const row = page.getByRole("row").filter({ hasText: "Rust traits explained" })
  await row.locator("button.chip.suggested").click()
  await expect(page.getByRole("heading", { name: "Review the suggested category" })).toBeVisible()
  await expect(page.getByText("Model’s reason: A programming tutorial.")).toBeVisible()
  await page.getByRole("button", { name: "Apply", exact: true }).click()
  await expect(row.locator("button.chip")).toHaveText("Practical how-tos › Coding")
  expect(await page.evaluate(async () => {
    const s = (await chrome.storage.local.get("yl.v2.aiSuggestions"))["yl.v2.aiSuggestions"] as Record<string, { status: string }>
    return s.aiU1.status
  })).toBe("accepted")
})

test("Settings: AI suggestions are off by default and explain what would be sent", async ({ ledger }) => {
  const { page, seed } = ledger
  await seed()
  await page.getByRole("link", { name: /Settings/ }).click()
  const section = page.locator("#ai-settings")
  await expect(section.getByRole("heading", { name: "AI suggestions" })).toBeVisible()
  await expect(page.getByText("Nothing is sent anywhere.")).toBeVisible()

  // decision models come first; Clef needs an account ID and a token
  await expect(section.getByLabel("Model provider")).toHaveValue("clef")
  await expect(section.getByLabel("Server address")).toHaveValue("https://api.cloudflare.com/client/v4")
  await expect(section.getByLabel("Model name")).toHaveValue("clef")
  await expect(section.getByRole("button", { name: "Turn on AI suggestions" })).toBeDisabled()
  await expect(section.getByText("Add your Cloudflare account ID.")).toBeVisible()
  await section.getByLabel("Cloudflare account ID").fill("0123456789abcdef0123456789abcdef")
  await expect(section.getByText("Add your API key.")).toBeVisible()
  await section.getByLabel("API key").fill("cf-test-token")
  await expect(section.getByRole("button", { name: "Turn on AI suggestions" })).toBeEnabled()
  await expect(section.getByText(/^Sent to Cloudflare Clef under your account/)).toBeVisible()
  await section.getByRole("button", { name: "Load models" }).click()
  await expect(section.getByText("Cloudflare Clef offers clef, clef-flash, clef-omni.", { exact: false })).toBeVisible()

  // Laya runs locally, needs no key
  await section.getByLabel("Model provider").selectOption("laya")
  await expect(section.getByLabel("Server address")).toHaveValue("http://localhost:8000/v1")
  await expect(section.getByLabel("API key")).toHaveCount(0)
  await expect(section.getByLabel("Cloudflare account ID")).toHaveCount(0)
  await expect(section.getByRole("button", { name: "Turn on AI suggestions" })).toBeEnabled()
  await expect(section.getByText(/It stays on your computer/)).toBeVisible()

  // a cloud provider needs a key, and says where the data goes
  await section.getByLabel("Model provider").selectOption("anthropic")
  await expect(section.getByLabel("Server address")).toHaveValue("https://api.anthropic.com/v1")
  await expect(section.getByLabel("Model name")).toHaveValue("claude-opus-5-5")
  await expect(section.getByRole("button", { name: "Turn on AI suggestions" })).toBeDisabled()
  await expect(section.getByText("Add your API key.")).toBeVisible()
  await expect(section.getByText(/Sent to Anthropic under your account/)).toBeVisible()
  await section.getByLabel("API key").fill("sk-ant-test")
  await expect(section.getByRole("button", { name: "Turn on AI suggestions" })).toBeEnabled()
  await expect(section.getByText("Add your API key.")).toHaveCount(0)

  // a server of your own is named by its address, not "under your account" of a provider
  await section.getByLabel("Model provider").selectOption("custom")
  await section.getByLabel("Server address").fill("https://llm.example.net/v1")
  await expect(section.getByText(/^Sent to llm\.example\.net under your account/)).toBeVisible()

  // the local-model guide
  await section.getByText("Set up Cloudflare Clef").click()
  await expect(section.getByText("Workers AI", { exact: false }).first()).toBeVisible()
  await section.getByText("Run a model on your own computer").click()
  await expect(section.getByText('LAYA_HOST=127.0.0.1 LAYA_MODELS=english laya-serve')).toBeVisible()
  await expect(section.getByText('launchctl setenv OLLAMA_ORIGINS "chrome-extension://*,moz-extension://*"')).toBeVisible()

  // the Review page points to setup while it's off
  await page.getByRole("navigation", { name: "Dashboard" }).getByRole("link", { name: /^Review/ }).click()
  await expect(page.getByRole("link", { name: "Set up AI suggestions" })).toBeVisible()
})
