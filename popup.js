// ============================================================
//  AGENTIC LOOP — Gemini primary, Ollama fallback
// ============================================================

const GEMINI_MODEL = "gemini-3.1-flash-lite-preview";
const OLLAMA_MODEL = "llama3.2";
const OLLAMA_BASES = ["http://127.0.0.1:11434", "http://localhost:11434"];
let OLLAMA_BASE = OLLAMA_BASES[0];

async function detectOllamaBase() {
  for (const base of OLLAMA_BASES) {
    try {
      const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) { OLLAMA_BASE = base; return true; }
    } catch (e) {}
  }
  return false;
}

// Full log of all raw LLM interactions
let llmLogs = [];
let conversationHistory = [];
let activeBackend = null;

// Tool definitions for Gemini function calling
const TOOL_DECLARATIONS = {
  function_declarations: [
    {
      name: "get_weather_forecast",
      description: "Fetches real weather forecast data for a city during a specific month. Returns average temperatures, precipitation, rainy days, and packing tips.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "City name to get weather for (e.g. 'Tokyo', 'Paris')" },
          month: { type: "string", description: "Month name or number (e.g. 'July', '7')" }
        },
        required: ["city", "month"]
      }
    },
    {
      name: "search_attractions",
      description: "Searches for top attractions in a city by category. Returns names, ratings, descriptions, costs and visit durations.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "City to search in" },
          category: { type: "string", description: "Category of attraction: food, temples, nature, culture, shopping, nightlife" },
          limit: { type: "number", description: "Max number of results to return (default 6)" }
        },
        required: ["city", "category"]
      }
    },
    {
      name: "build_day_plan",
      description: "Builds a structured day-by-day itinerary from a list of attractions and weather data.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "City for the trip" },
          days: { type: "number", description: "Number of days for the trip" },
          attractions: { type: "array", items: { type: "object" }, description: "Array of attraction objects from search_attractions" },
          weather: { type: "object", description: "Weather object from get_weather_forecast" },
          interests: { type: "string", description: "User's stated interests e.g. 'food and temples'" }
        },
        required: ["city", "days", "attractions"]
      }
    }
  ]
};

// ── API CALLERS ──────────────────────────────────────────────

async function callGemini(apiKey, messages, systemPrompt) {
  const contents = messages.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    tools: [TOOL_DECLARATIONS],
    tool_config: { function_calling_config: { mode: "AUTO" } },
    generation_config: { temperature: 0.7, max_output_tokens: 2048 }
  };

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );

  if (!res.ok) {
    const err = await res.json();
    throw new Error(`Gemini API error: ${err.error?.message || res.status}`);
  }

  const data = await res.json();
  return parseGeminiResponse(data);
}

function parseGeminiResponse(data) {
  const candidate = data.candidates?.[0];
  if (!candidate) throw new Error("No candidates in Gemini response");

  const parts = candidate.content?.parts || [];
  const textParts = parts.filter(p => p.text).map(p => p.text).join("\n");
  const toolCalls = parts
    .filter(p => p.functionCall)
    .map(p => ({ name: p.functionCall.name, args: p.functionCall.args }));

  return {
    text: textParts,
    toolCalls,
    finishReason: candidate.finishReason,
    raw: data
  };
}

async function callOllama(messages, systemPrompt) {
  // Build Ollama-compatible messages
  const ollamaMessages = [
    { role: "system", content: systemPrompt },
    ...messages.map(m => ({ role: m.role, content: m.content }))
  ];

  const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: window._ollamaModel || OLLAMA_MODEL,
      messages: ollamaMessages,
      stream: false,
      options: { temperature: 0.7 }
    })
  });

  if (!res.ok) throw new Error(`Ollama error: ${res.status}`);
  const data = await res.json();
  const content = data.message?.content || "";

  // Parse tool calls from Ollama text (basic extraction)
  const toolCalls = extractToolCallsFromText(content);
  return { text: content, toolCalls, raw: data };
}

function extractToolCallsFromText(text) {
  // Ollama doesn't support native function calling — parse JSON from text
  const calls = [];
  const regex = /TOOL_CALL:\s*(\{[\s\S]*?\})/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    try {
      const obj = JSON.parse(match[1]);
      if (obj.name && obj.args) calls.push(obj);
    } catch (e) {}
  }
  return calls;
}

// ── TOOL DISPATCHER ──────────────────────────────────────────

async function dispatchTool(name, args) {
  const tools = window.TRAVEL_TOOLS;
  if (!tools[name]) return { error: `Unknown tool: ${name}` };
  try {
    return await tools[name](args);
  } catch (err) {
    return { error: `Tool ${name} failed: ${err.message}` };
  }
}

// ── MAIN AGENTIC LOOP ─────────────────────────────────────────

async function runAgentLoop(userQuery, apiKey, onStep) {
  llmLogs = [];
  conversationHistory = [];
  activeBackend = null;

  const systemPrompt = `You are an expert travel planning agent. You help users plan detailed, personalized trips.

You have access to these tools:
1. get_weather_forecast(city, month) — fetches real weather data
2. search_attractions(city, category, limit) — finds top attractions by category
3. build_day_plan(city, days, attractions, weather, interests) — builds a structured itinerary

Your job is to:
1. First get the weather for the destination and travel month
2. Then search for attractions matching the user's interests (call search_attractions MULTIPLE times for different categories)
3. Finally call build_day_plan with ALL collected attractions and weather data
4. Synthesize everything into a friendly, detailed final itinerary

IMPORTANT: Always make multiple tool calls before giving the final answer. Be thorough.
Always explain your reasoning before each tool call.`;

  conversationHistory.push({ role: "user", content: userQuery });

  let stepCount = 0;
  const maxSteps = 8;
  let allAttractions = [];
  let weatherData = null;
  let finalItinerary = null;
  let useOllama = false;

  // Test Gemini first
  if (apiKey) {
    try {
      onStep({ type: "backend", message: "Connecting to Gemini API..." });
      const testRes = await callGemini(apiKey, conversationHistory, systemPrompt);
      activeBackend = "gemini";
      onStep({ type: "backend", message: "✓ Connected to Gemini" });
      // Process this first response
      await processLLMResponse(testRes, systemPrompt, apiKey, onStep, allAttractions, { weatherData, finalItinerary, stepCount, maxSteps, userQuery, useOllama });
      return; // processLLMResponse handles the full loop
    } catch (err) {
      onStep({ type: "backend", message: `Gemini failed (${err.message}) — falling back to Ollama...` });
      useOllama = true;
    }
  } else {
    useOllama = true;
  }

  if (useOllama) {
    try {
      onStep({ type: "backend", message: "Connecting to Ollama (localhost:11434)..." });
      const ok = await detectOllamaBase();
      if (!ok) throw new Error("No response from Ollama");

      // Check which models are available
      const tagsRes = await fetch(`${OLLAMA_BASE}/api/tags`);
      const tagsData = await tagsRes.json();
      const models = (tagsData.models || []).map(m => m.name);
      const preferred = ["llama3.2", "llama3.1", "llama3", "mistral", "gemma2", "gemma"];
      const chosenModel = preferred.find(m => models.some(am => am.startsWith(m))) || models[0];
      if (!chosenModel) throw new Error(`No models pulled. Run: ollama pull llama3.2`);

      // Update the model to use
      window._ollamaModel = chosenModel;
      activeBackend = "ollama";
      onStep({ type: "backend", message: `✓ Connected to Ollama (${chosenModel})` });
    } catch (err) {
      onStep({ type: "error", message: "Both Gemini and Ollama unavailable. Please check your API key or Ollama installation." });
      return;
    }

    // Modify system prompt for Ollama (no native function calling)
    const ollamaSystem = systemPrompt + `\n\nTo call a tool, output exactly: TOOL_CALL: {"name": "tool_name", "args": {...}}
Then wait for the result before continuing. Always call tools in sequence.`;

    const state = { weatherData: null, finalItinerary: null, allAttractions: [], stepCount: 0 };
    await runOllamaLoop(ollamaSystem, onStep, state, userQuery);
  }
}

async function processLLMResponse(response, systemPrompt, apiKey, onStep, allAttractions, state) {
  const logEntry = {
    timestamp: new Date().toISOString(),
    backend: "gemini",
    step: state.stepCount + 1,
    request: { messages: conversationHistory.map(m => ({ role: m.role, preview: m.content.slice(0, 200) })) },
    response: response.raw
  };
  llmLogs.push(logEntry);

  // Display LLM reasoning text
  if (response.text) {
    onStep({ type: "thinking", message: response.text });
    conversationHistory.push({ role: "assistant", content: response.text });
  }

  // No tool calls = final answer
  if (!response.toolCalls || response.toolCalls.length === 0) {
    onStep({ type: "final", message: response.text });
    return;
  }

  // Process each tool call
  for (const toolCall of response.toolCalls) {
    state.stepCount++;
    if (state.stepCount > state.maxSteps) {
      onStep({ type: "error", message: "Max steps reached" });
      return;
    }

    onStep({
      type: "tool_call",
      tool: toolCall.name,
      args: toolCall.args
    });

    const result = await dispatchTool(toolCall.name, toolCall.args);

    // Track state
    if (toolCall.name === "get_weather_forecast" && !result.error) state.weatherData = result;
    if (toolCall.name === "search_attractions" && !result.error && result.attractions) {
      allAttractions.push(...result.attractions);
    }
    if (toolCall.name === "build_day_plan" && !result.error) state.finalItinerary = result;

    onStep({
      type: "tool_result",
      tool: toolCall.name,
      result
    });

    // Add tool result to history — if weather failed, instruct LLM to move on
    let resultMsg;
    if (result.error && toolCall.name === "get_weather_forecast") {
      resultMsg = `Tool ${toolCall.name} result: ${JSON.stringify(result)}. Weather data is unavailable — skip it and proceed directly to calling search_attractions for the user's interests.`;
    } else {
      resultMsg = `Tool ${toolCall.name} result: ${JSON.stringify(result, null, 2)}`;
    }
    conversationHistory.push({ role: "user", content: resultMsg });

    logEntry.toolCalls = logEntry.toolCalls || [];
    logEntry.toolCalls.push({ tool: toolCall.name, args: toolCall.args, result });
  }

  // Continue the loop
  if (state.stepCount <= state.maxSteps) {
    const nextRes = await callGemini(apiKey, conversationHistory, systemPrompt);
    await processLLMResponse(nextRes, systemPrompt, apiKey, onStep, allAttractions, state);
  }
}

async function runOllamaLoop(systemPrompt, onStep, state, userQuery) {
  while (state.stepCount < 10) {
    state.stepCount++;

    const res = await callOllama(conversationHistory, systemPrompt);
    llmLogs.push({
      timestamp: new Date().toISOString(),
      backend: "ollama",
      step: state.stepCount,
      request: { messages: conversationHistory.slice(-3) },
      response: res.raw
    });

    if (res.text) {
      const cleanText = res.text.replace(/TOOL_CALL:[\s\S]*?(\n|$)/g, "").trim();
      if (cleanText) onStep({ type: "thinking", message: cleanText });
      conversationHistory.push({ role: "assistant", content: res.text });
    }

    if (!res.toolCalls || res.toolCalls.length === 0) {
      onStep({ type: "final", message: res.text });
      return;
    }

    for (const toolCall of res.toolCalls) {
      onStep({ type: "tool_call", tool: toolCall.name, args: toolCall.args });
      const result = await dispatchTool(toolCall.name, toolCall.args);
      if (toolCall.name === "get_weather_forecast") state.weatherData = result;
      if (toolCall.name === "search_attractions" && result.attractions) {
        state.allAttractions.push(...result.attractions);
      }
      onStep({ type: "tool_result", tool: toolCall.name, result });
      conversationHistory.push({ role: "user", content: `Tool ${toolCall.name} result: ${JSON.stringify(result)}` });
    }
  }
}

// ── UI RENDERING ─────────────────────────────────────────────

function renderStep(step) {
  const chain = document.getElementById("reasoning-chain");
  const el = document.createElement("div");

  switch (step.type) {
    case "backend":
      el.className = "step step-backend";
      el.innerHTML = `<span class="step-icon">⚙️</span><span class="step-text">${escapeHtml(step.message)}</span>`;
      break;

    case "thinking":
      el.className = "step step-thinking";
      const shortThink = step.message.length > 300 ? step.message.slice(0, 300) + "…" : step.message;
      el.innerHTML = `<span class="step-icon">🧠</span><div class="step-content"><div class="step-label">Reasoning</div><div class="step-text">${escapeHtml(shortThink)}</div></div>`;
      break;

    case "tool_call":
      el.className = "step step-tool-call";
      const argsStr = JSON.stringify(step.args, null, 2);
      el.innerHTML = `
        <span class="step-icon">🔧</span>
        <div class="step-content">
          <div class="step-label">Tool Call → <code>${escapeHtml(step.tool)}</code></div>
          <pre class="code-block">${escapeHtml(argsStr)}</pre>
        </div>`;
      break;

    case "tool_result":
      el.className = "step step-tool-result";
      const resultStr = JSON.stringify(step.result, null, 2);
      const shortResult = resultStr.length > 800 ? resultStr.slice(0, 800) + "\n  …" : resultStr;
      el.innerHTML = `
        <span class="step-icon">✅</span>
        <div class="step-content">
          <div class="step-label">Result from <code>${escapeHtml(step.tool)}</code></div>
          <pre class="code-block">${escapeHtml(shortResult)}</pre>
        </div>`;
      break;

    case "final":
      el.className = "step step-final";
      el.innerHTML = `<span class="step-icon">🗺️</span><div class="step-content"><div class="step-label">Final Itinerary</div><div class="final-text">${formatMarkdown(step.message)}</div></div>`;
      // Scroll to final result
      setTimeout(() => el.scrollIntoView({ behavior: "smooth" }), 100);
      break;

    case "error":
      el.className = "step step-error";
      el.innerHTML = `<span class="step-icon">❌</span><span class="step-text">${escapeHtml(step.message)}</span>`;
      break;
  }

  chain.appendChild(el);
  chain.scrollTop = chain.scrollHeight;

  // Update backend badge
  if (step.type === "backend" && step.message.includes("✓")) {
    const badge = document.getElementById("backend-badge");
    if (badge) {
      badge.textContent = step.message.includes("Gemini") ? "● Gemini" : "● Ollama";
      badge.classList.remove("hidden");
    }
  }

  // Update step counter
  const counter = document.getElementById("step-counter");
  if (counter) {
    const steps = document.querySelectorAll(".step:not(.step-backend)").length;
    if (steps > 0) counter.textContent = `${steps} step${steps !== 1 ? "s" : ""}`;
  }
}

function formatMarkdown(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/^# (.+)$/gm, "<h2>$1</h2>")
    .replace(/^- (.+)$/gm, "<li>$1</li>")
    .replace(/(<li>.*<\/li>)/gs, "<ul>$1</ul>")
    .replace(/\n{2,}/g, "<br><br>")
    .replace(/\n/g, "<br>");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── EXPORT LOGS ───────────────────────────────────────────────

function exportLogs() {
  const exportData = {
    export_time: new Date().toISOString(),
    backend_used: activeBackend || "unknown",
    query: conversationHistory[0]?.content || "",
    total_llm_calls: llmLogs.length,
    conversation_history: conversationHistory,
    llm_logs: llmLogs
  };

  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `travel-agent-logs-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── SETTINGS ──────────────────────────────────────────────────

function loadSettings() {
  chrome.storage.local.get(["geminiApiKey"], (result) => {
    if (result.geminiApiKey) {
      document.getElementById("api-key").value = result.geminiApiKey;
    }
  });
}

function saveApiKey(key) {
  chrome.storage.local.set({ geminiApiKey: key });
}

// ── INIT ──────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  loadSettings();

  const planBtn = document.getElementById("plan-btn");
  const exportBtn = document.getElementById("export-btn");
  const queryInput = document.getElementById("query");
  const apiKeyInput = document.getElementById("api-key");
  const toggleSettings = document.getElementById("toggle-settings");
  const settingsPanel = document.getElementById("settings-panel");
  const clearBtn = document.getElementById("clear-btn");

  toggleSettings.addEventListener("click", () => {
    settingsPanel.classList.toggle("hidden");
    toggleSettings.textContent = settingsPanel.classList.contains("hidden") ? "⚙ Settings" : "✕ Close";
  });

  apiKeyInput.addEventListener("change", () => {
    if (apiKeyInput.value.trim()) saveApiKey(apiKeyInput.value.trim());
  });

  planBtn.addEventListener("click", async () => {
    const query = queryInput.value.trim();
    if (!query) return;

    const chain = document.getElementById("reasoning-chain");
    chain.innerHTML = "";
    exportBtn.classList.add("hidden");
    planBtn.disabled = true;
    planBtn.textContent = "Planning…";
    clearBtn.classList.add("hidden");

    const apiKey = apiKeyInput.value.trim() || null;

    try {
      await runAgentLoop(query, apiKey, (step) => {
        renderStep(step);
        if (step.type === "final") {
          exportBtn.classList.remove("hidden");
          clearBtn.classList.remove("hidden");
          planBtn.disabled = false;
          planBtn.textContent = "Plan My Trip";
        }
        if (step.type === "error") {
          planBtn.disabled = false;
          planBtn.textContent = "Plan My Trip";
        }
      });
    } catch (err) {
      renderStep({ type: "error", message: err.message });
      planBtn.disabled = false;
      planBtn.textContent = "Plan My Trip";
    }
  });

  exportBtn.addEventListener("click", exportLogs);

  clearBtn.addEventListener("click", () => {
    document.getElementById("reasoning-chain").innerHTML = "";
    exportBtn.classList.add("hidden");
    clearBtn.classList.add("hidden");
    llmLogs = [];
    conversationHistory = [];
  });

  // Allow Enter key
  queryInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      planBtn.click();
    }
  });

  // Example chips
  document.querySelectorAll(".example-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      queryInput.value = chip.dataset.q;
      queryInput.focus();
    });
  });
});


