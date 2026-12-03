# Choosing and setting up a model

YT Ledger can ask a model you choose to suggest a category for each video that doesn't have one yet. Suggestions wait on the **Review** page. Nothing counts as categorized until you approve it. The feature is off by default.

## Two kinds of model

**Decision models** (Cloudflare Clef, Laya, Typesafe Jev) are built for exactly this. They don't write an answer. They read one video and your list of categories and return a probability for every category, in a single pass. The answer is always one of your own categories, the percentages come from the model's own scoring rather than from text it writes about itself, and a video takes well under a second.

**Language models** (Llama, Gemma and Qwen through Ollama or LM Studio, or Claude, GPT and Gemini in the cloud) write their answer. They're slower, seconds per video, but a large one reads nuance well and explains each suggestion in a sentence.

How they compared on the same 12 real videos and an 8-category ladder with about 35 subcategories:

| Model | Where it runs | Time for 12 videos | Filed sensibly |
|---|---|---:|---|
| Cloudflare Clef (`clef`) | Cloudflare, your account | 2 s | 11 of 12 |
| Cloudflare Clef (`clef-flash`) | Cloudflare, your account | 2 s | 10 of 12 |
| Gemma 4 31B (Ollama) | your computer (32 GB+) | 280 s | 12 of 12 |
| Laya (`english`) | your computer | 3 s | 5 of 12 |

Laya is fast and private but struggles when categories overlap, like "Tech news" vs "Software Tech › Interesting / News". It does well with clear-cut categories, and it marks its unsure picks as **Unsure**, so they're easy to check.

## Cloudflare Clef (recommended)

Clef is Cloudflare's decision model on Workers AI. At Cloudflare's current prices it costs about 2 to 4 cents per 100 videos, billed to your Cloudflare account beyond Workers AI's free daily allowance. Cloudflare lists Clef as keeping no request data.

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com). A free account works. Copy your **Account ID** from the home page's **Account details**, or from the address bar: it's the 32 letters and digits after `dash.cloudflare.com/`.
2. Open **My Profile → API Tokens** ([direct link](https://dash.cloudflare.com/profile/api-tokens)) and create a token from the **Workers AI** template, or a custom token with **Account → Workers AI → Read** and **Edit**.
3. In YT Ledger, open **Settings → AI suggestions**, choose **Cloudflare Clef**, paste the account ID and the token, and click **Test connection**. The browser asks whether YT Ledger may contact `api.cloudflare.com`. Choose **Allow**.
4. Click **Turn on AI suggestions**.

`clef` is the most accurate. `clef-flash` is smaller and faster. `clef-omni` more often stops at the top-level category when it isn't sure of the subcategory.

## Laya (decision model on your computer)

[Laya](https://laya.convaiinnovations.com/) is an open decision model that runs on your computer with Python 3.10 or later. It usually answers in under half a second per video on a laptop, needs no account, and nothing leaves your computer.

1. Install it. With [uv](https://docs.astral.sh/uv/):

   ```sh
   uv tool install "laya[serve]"
   ```

   Or in a Python virtual environment: `pip install "laya[serve]"`.

2. Start the server. The first start downloads about 1 GB. `LAYA_HOST=127.0.0.1` keeps it private to your computer; without it Laya listens on your whole network.

   ```sh
   LAYA_HOST=127.0.0.1 LAYA_MODELS=english laya-serve
   ```

   Windows (PowerShell):

   ```powershell
   $env:LAYA_HOST="127.0.0.1"; $env:LAYA_MODELS="english"; laya-serve
   ```

3. In YT Ledger, choose **Laya (on this computer)**. The address is `http://localhost:8000/v1` and the model is `english`; use `multilingual` for titles in other languages. Click **Test connection** and choose **Allow** when the browser asks.

Unlike Ollama, Laya needs no extra setting to accept requests from the extension.

## Typesafe Jev

Jev is Typesafe's hosted decision model, and the one whose API Clef and Laya follow. Choose **Typesafe Jev**, paste an API key from your Typesafe console, and test the connection. It's billed to your Typesafe account.

## Ollama (language model on your computer)

A small open language model needs no account or API key, costs nothing to run, and keeps your watch history on your machine. Any laptop from the last few years with 8 GB of memory can run one; a large model needs 32 GB or more.

### 1. Install Ollama

Download Ollama from [ollama.com/download](https://ollama.com/download). It runs on macOS, Windows and Linux. Start it once after installing: on macOS and Windows it lives in the menu bar or system tray.

### 2. Download a model

In a terminal:

```sh
ollama pull llama3.2:3b
```

| Model | Download | Good for |
|---|---:|---|
| `llama3.2:3b` | 2 GB | 8 GB laptops. Fast, decent. |
| `qwen3:4b` | 2.5 GB | 8 GB laptops. Follows instructions well. |
| `gemma3:4b` | 3.3 GB | 8–16 GB laptops. Better at nuance. |
| `gemma3:12b` | 8 GB | 16 GB+ laptops. Noticeably more accurate. |

Larger models suggest better categories but take longer. A batch of six videos takes a few seconds on a 3B model with a recent laptop GPU, and longer on CPU only. Suggestions run in the background, so you can keep using the browser.

### 3. Let the browser talk to Ollama

By default Ollama only answers requests from web pages it trusts, and browser extensions aren't on that list. It refuses them with `403 Forbidden`. Allow extensions with the `OLLAMA_ORIGINS` setting, then restart Ollama.

**macOS:**

```sh
launchctl setenv OLLAMA_ORIGINS "chrome-extension://*,moz-extension://*"
```

Then quit Ollama from the menu bar and open it again. `launchctl setenv` lasts until you restart your Mac. To make it permanent, add the same line to a login script, or run `ollama serve` yourself from a shell where `OLLAMA_ORIGINS` is exported.

**Windows:**

```bat
setx OLLAMA_ORIGINS "chrome-extension://*,moz-extension://*"
```

Then quit Ollama from the system tray and start it again. `setx` is permanent for your user account.

**Linux (systemd):**

```sh
sudo systemctl edit ollama
# add under [Service]:
Environment="OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*"
sudo systemctl restart ollama
```

To check that it worked, run this. It should print `200`, not `403`:

```sh
curl -s -o /dev/null -w "%{http_code}\n" -H "Origin: chrome-extension://test" http://localhost:11434/api/tags
```

### 4. Connect it in YT Ledger

1. Open the YT Ledger dashboard, then **Settings → AI suggestions**.
2. Choose **Ollama (on this computer)**. The server address fills in as `http://localhost:11434`.
3. Click **Load models** and pick the model you downloaded. The browser asks whether YT Ledger may contact `localhost`. Choose **Allow**.
4. Click **Test connection**. It asks the model to file a sample cooking video and tells you whether it worked.
5. Click **Turn on AI suggestions**. YT Ledger then asks the model about your uncategorized videos. After that it does the same after each sync, unless you untick **Suggest automatically after each sync**.

Review the results on the **Review** page:

- **Approve** keeps the suggested category, the same as picking it yourself.
- **Change…** lets you pick another category.
- **Dismiss** leaves the video uncategorized.

**Approve the N confident ones** approves only the suggestions the model was sure about.

## LM Studio (language model on your computer)

[LM Studio](https://lmstudio.ai) is an app with a model browser built in.

1. Download a model in LM Studio (any of the models above work).
2. Open the **Developer** tab and start the server. Turn on **Enable CORS**.
3. In YT Ledger, choose **LM Studio (on this computer)**. The address is `http://localhost:1234/v1`.

## Cloud language models

If you'd rather not run a model yourself, choose **OpenAI**, **Anthropic (Claude)**, **Google (Gemini)** or **OpenRouter** and paste an API key from that provider. **Other OpenAI-compatible server** covers Groq, Mistral, DeepSeek, Together, vLLM, llama.cpp's server and anything else that speaks the `/chat/completions` API.

With a cloud model, video details go to that provider under your account and its privacy terms. You pay for what you use, usually fractions of a cent per batch. Settings shows exactly what is sent before you turn anything on.

## What the model sees

For each video, YT Ledger sends:

- your category and subcategory names, in ladder order
- up to two example titles you already filed under each one, so the model learns how you categorize (sent with every request; a decision model gets them as each category's description)
- each uncategorized video's title, channel and length
- each video's description, if **Include video descriptions** is on. YT Ledger reads it from the video's public YouTube page, trims it to 400 characters, removes links, and never stores it.

The model never sees your watch dates, watch times, budgets or any other history. Your API key and the AI settings stay in this browser profile and are never included in backups.

## If suggestions look poor

- Try a stronger model. Clef, `gemma3:12b` or a cloud language model is noticeably better than Laya or a 3B model at telling similar categories apart.
- File a few videos in each category by hand first. The model uses your own filing as examples.
- Make category and subcategory names descriptive. "Coding" says more to a model than "Misc 2".
- "No good fit" is a real answer: it means the model didn't think any of your categories matched. Choose one yourself, or dismiss it.

## Troubleshooting

| Message | What to do |
|---|---|
| The server rejected the API key (Authentication error) | For Clef, check the token has Workers AI access and the account ID is the one the token belongs to. |
| Couldn't reach localhost:8000 | Laya isn't running. Start `laya-serve`. |
| The server answered, but not like a decision model | The address points at something else. Laya's ends in `/v1`; Clef's is `https://api.cloudflare.com/client/v4`. |
| Ollama refused the browser's request | Set `OLLAMA_ORIGINS` as in step 3 and restart Ollama. |
| Couldn't reach localhost:11434 | Ollama isn't running. Start it, or run `ollama serve`. |
| The server couldn't find that model or address | Check the model name with `ollama list`, or click **Load models**. |
| YT Ledger needs your permission to contact this server | Click **Test connection** and choose **Allow** when the browser asks. |
| The model's answer couldn't be read | Small models sometimes reply in the wrong format. Try again, or use a larger model. |
| A run stops partway | Each batch is saved as soon as it finishes. Click **Suggest categories** on the Review page to continue. A video the model fails to answer twice is left out of automatic runs, but clicking **Suggest categories** tries it again. |
