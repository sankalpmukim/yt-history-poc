/**
 * Dashboard-side glue for AI suggestions: host access for the user's model
 * server, and asking the background worker (the single writer for runs) to
 * make suggestions.
 */

import { originPatternFor, type Fetcher } from "../../core/ai"

/**
 * Ask for permission to contact the model server. Call it FIRST in a click
 * handler, before any await: Firefox only shows the prompt during the user
 * gesture. Resolves true when access is (already) granted.
 */
export function requestServerAccess(baseUrl: string): Promise<boolean> {
  const pattern = originPatternFor(baseUrl)
  if (!pattern) return Promise.resolve(false)
  try {
    return chrome.permissions.request({ origins: [pattern] }).catch(() => false)
  } catch {
    return Promise.resolve(false)
  }
}

export async function hasServerAccess(baseUrl: string): Promise<boolean> {
  const pattern = originPatternFor(baseUrl)
  if (!pattern) return false
  try {
    return await chrome.permissions.contains({ origins: [pattern] })
  } catch {
    return false
  }
}

/** fetch from the dashboard page (Test connection, Load models) */
export const pageFetcher: Fetcher = (url, init) => fetch(url, init)

export async function askForSuggestions(videoIds?: string[]): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await chrome.runtime.sendMessage({ type: "yl.aiSuggest", videoIds })
    if (res && typeof res.message === "string") return res
    return { ok: false, message: "YT Ledger didn’t respond. Reload the extension and try again." }
  } catch (e: any) {
    return { ok: false, message: `Couldn’t start suggestions: ${e?.message ?? String(e)}` }
  }
}
