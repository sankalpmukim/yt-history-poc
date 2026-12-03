# Privacy Policy

YT Ledger is a browser extension that turns your YouTube watch history into a local ledger with categories and budgets.

**Everything stays in your browser.**

- YT Ledger has no server, no account system, no analytics and no tracking.
- Your ledger (watched videos, categories, rules, budgets and settings) is stored only in the browser's extension storage on your device.
- To record watch history, the extension reads the YouTube history page in your own logged-in browser session. To estimate watch time, it looks up public video durations on public YouTube watch pages. These requests go to YouTube only, like a normal page visit, and contain no data about you beyond the request itself.
- Nothing you watch, categorize or export is ever sent to the developer. Nothing is sent to any third party unless you turn on AI suggestions (below).

**Optional AI suggestions.** This feature is off by default. If you turn it on, you choose a language model server, and YT Ledger sends it what it needs to suggest categories:

- your category and subcategory names
- up to two example titles you already filed under each
- each uncategorized video's title, channel and length
- each video's description, if you allow it (read from the video's public YouTube page, trimmed, and never stored)

If the server runs on your own computer (for example Laya, Ollama or LM Studio), this data stays on your computer. If you choose a cloud provider (for example Cloudflare Workers AI, Typesafe, OpenAI, Anthropic, Google, OpenRouter or another server you enter), the data goes to that provider under your own account and is handled under that provider's privacy terms. Watch dates, watch times, budgets and the rest of your history are never sent. Your API key is stored only in this browser profile and is never included in exports or backups. The extension asks for access to that one server only when you set it up. Turning the feature off stops all sending.
- You can export your data (CSV/JSON) or delete it at any time from the dashboard; uninstalling the extension removes all stored data.

YT Ledger is open source (MIT); you can inspect exactly what it does at https://github.com/sankalpmukim/yt-history-poc.

Contact: sankalpmukim@gmail.com
