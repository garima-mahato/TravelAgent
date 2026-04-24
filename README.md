# ✈ Travel Planner Agent — Chrome Extension

An agentic AI travel planner that reasons step-by-step, calls real tools, and builds a personalized day-by-day itinerary. Powered by **Gemini 2.0 Flash** with automatic fallback to **Ollama** (local LLMs).

---

## 📸 What It Does

You type a trip request like:
> *"Plan a 5-day trip to Tokyo in July. I love street food and temples."*

The agent then:
1. 🧠 **Reasons** about what information it needs
2. 🔧 **Calls tools** — fetches real weather data, searches attractions by category
3. 📋 **Builds** a structured day-by-day itinerary
4. ✉ **Emails** the itinerary to any Gmail address

Every step — each thought, tool call, and result — is shown live in the UI.

---

## 🗂 File Structure

```
travel-planner-extension/
├── manifest.json     # Chrome extension config (MV3)
├── popup.html        # Extension UI
├── popup.js          # Agentic loop, LLM calls, UI rendering
├── tools.js          # 3 tool implementations
├── styles.css        # Styling
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## 🚀 Installation

### 1. Get the extension files
Unzip `travel-planner-extension.zip` to a folder on your computer.

### 2. Load into Chrome
1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer Mode** (toggle in the top-right corner)
3. Click **Load unpacked**
4. Select the `travel-planner-extension/` folder

The extension icon will appear in your Chrome toolbar.

---

## 🔑 API Key Setup

Click **⚙ Settings** in the extension popup.

### Option A — Gemini (recommended)
1. Get a free API key at [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey) — no billing required
2. Paste the key (`AIza…`) into the **Gemini API Key** field
3. It saves automatically when you tab out

### Option B — Ollama (local, no key needed)
If no Gemini key is provided, the extension automatically falls back to Ollama.

**Requirements:**
- [Ollama](https://ollama.com) installed and running
- At least one model pulled: `ollama pull llama3.2`
- Ollama must be started with CORS enabled for Chrome extensions:

```bash
OLLAMA_ORIGINS=* ollama serve
```

> **Why `OLLAMA_ORIGINS=*`?** Chrome extensions have a unique `chrome-extension://` origin. Ollama blocks cross-origin requests by default — this flag allows it.

The extension auto-detects which models you have pulled and picks the best available one (prefers llama3.2 → llama3.1 → mistral → gemma2).

---

## 🔁 How the Agentic Loop Works

The agent makes **multiple sequential LLM calls**, passing the full conversation history each time — this is what makes it "agentic" rather than a single prompt.

```
User query
    ↓
[Call 1] LLM reasons → calls get_weather_forecast(city, month)
    ↓ Real weather data returned
[Call 2] LLM reasons → calls search_attractions(city, "food")
    ↓ Attractions list returned
[Call 3] LLM reasons → calls search_attractions(city, "temples")
    ↓ Attractions list returned
[Call 4] LLM reasons → calls build_day_plan(city, days, all_attractions, weather)
    ↓ Structured itinerary returned
[Call 5] LLM synthesizes → Final markdown itinerary
```

Each LLM call receives the **entire prior conversation** as context — every tool result is fed back in so the model builds on what it already knows.

---

## 🔧 The 3 Tools

### `get_weather_forecast(city, month)`
Fetches real historical climate data via the [Open-Meteo Archive API](https://open-meteo.com) (free, no key needed). Uses last year's data for the target month — accurate for trip planning regardless of how far ahead you're travelling.

Falls back to a curated climate dataset for: Tokyo, Paris, Bali, Barcelona, Dubai, London, Rome, New York.

**Returns:** avg high/low temps, rainy days, precipitation, packing tips, best time of day

### `search_attractions(city, category, limit?)`
Searches a built-in curated database of top attractions across 6 cities. Supports categories: `food`, `temples`, `nature`, `culture`, `shopping`, `nightlife`.

**Supported cities with full data:** Tokyo, Paris, Bali, New York, Barcelona, Dubai

**Returns:** attraction names, ratings, visit durations, costs, indoor/outdoor flag, descriptions

### `build_day_plan(city, days, attractions, weather?, interests?)`
Constructs a full day-by-day itinerary from the collected attractions and weather data. Groups attractions by theme, assigns morning/afternoon/evening time slots, estimates daily budget.

**Returns:** themed daily schedule, travel tips, estimated budget per day, general advice

---

## ✉ Email Itinerary via Gmail

After the itinerary is generated, a Gmail row appears:

1. Enter any email address
2. Click **Send →**
3. Gmail opens in a new tab with the itinerary pre-composed — subject, recipient, and full body ready to send

> No OAuth or Gmail API key needed. Uses Gmail's compose URL (`mail.google.com/mail/?view=cm&...`).

---

## ⬇ Export LLM Logs

Click **⬇ Export Logs** after planning completes. Downloads a `.json` file containing:

- Every raw API request and response
- Full conversation history
- All tool calls and their results
- Timestamps and backend used

Useful for debugging, auditing the agent's reasoning, or academic analysis.

---

## 🌍 Supported Destinations

Full attraction data is available for:

| City | Food | Temples | Nature | Culture |
|------|------|---------|--------|---------|
| Tokyo | ✓ | ✓ | ✓ | ✓ |
| Paris | ✓ | ✓ | — | ✓ |
| Bali | ✓ | ✓ | ✓ | — |
| Barcelona | ✓ | ✓ | — | ✓ |
| Dubai | ✓ | ✓ | ✓ | — |
| New York | ✓ | — | ✓ | ✓ |

For other cities, the agent generates sensible generic suggestions.

---

## ⚙️ Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| LLM Backend | Gemini 2.0 Flash | Falls back to Ollama if key absent/invalid |
| Ollama Model | Auto-detected | Prefers llama3.2, then llama3.1, mistral, gemma2 |
| Max Agent Steps | 8 | Prevents infinite loops |
| Attractions per search | 6 | Configurable via `limit` param |

---

## 🐛 Troubleshooting

**"Both Gemini and Ollama unavailable"**
- Check your Gemini API key is correct in Settings
- If using Ollama: make sure it's running with `OLLAMA_ORIGINS=* ollama serve`
- Verify a model is pulled: `ollama list`

**"You exceeded your current quota" (Gemini)**
- You've hit the free tier rate limit. Wait a few minutes, or enable billing at [aistudio.google.com](https://aistudio.google.com), or switch to Ollama.

**Weather always shows estimated data**
- The Open-Meteo archive API may be temporarily unavailable. The extension falls back to curated climate data automatically — results are still accurate.

**Gmail tab doesn't open**
- Chrome may be blocking popups. Allow popups from the extension in Chrome settings, or check that the `tabs` permission is listed in `manifest.json`.

---

## 🛠 Tech Stack

- **Chrome Extension** — Manifest V3
- **LLM** — Gemini 2.0 Flash (Google AI Studio) / Ollama (local)
- **Function Calling** — Gemini native tool use; text-parsed for Ollama
- **Weather API** — Open-Meteo Archive API (free, no key)
- **Email** — Gmail compose URL (no OAuth needed)
- **Fonts** — Syne (display), DM Sans (body), DM Mono (code)

---

## 📄 License

MIT — free to use, modify, and distribute.
