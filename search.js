/* Yoph Search — the browser half.
 *
 * The URL is the state: ?q= is the query, ?tab= is web|images|ai and ?page=
 * is the page. The blank home only holds the bar; a query opens the results
 * page with the bar at the top. The theme is the account's suite setting.
 */
(() => {
  "use strict";

  const API = "https://yoph-search.yoph-tools.workers.dev";
  const AUTH = "https://yoph.yoph-tools.workers.dev/";
  const AI_PAGE = "https://yoph-kill.github.io/yoph-tools/ai.html";
  const BRAVE_PROXY = "https://r.jina.ai/";
  const DOGPILE_API = "https://www.dogpile.com/api/search";
  const WEATHER_GEO = "https://geocoding-api.open-meteo.com/v1/search";
  const WEATHER_API = "https://api.open-meteo.com/v1/forecast";
  const TRANSLATE_API = "https://api.mymemory.translated.net/get";
  const DOWNLOADS = "https://yoph-kill.github.io/yoph-tools/downloads.html";
  const TABS = ["web", "images"];
  const K_TOKEN = "yoph.token";
  const K_USER = "yoph.user";
  const K_THEME = "yoph.theme";
  const K_AI = "yoph-search.aimode";
  const K_PROMO = "yoph.promo.dismissed";

  const $ = (sel, scope = document) => scope.querySelector(sel);
  const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];

  /* Yophuim signs in to the same account, and it puts the token in a cookie
     on this origin so every Yoph page opens signed in. localStorage stays the
     first choice; the cookie is the bridge. */
  function cookieToken() {
    const hit = document.cookie.split("; ").find((row) => row.startsWith(K_TOKEN + "="));
    if (!hit) return "";
    try { return decodeURIComponent(hit.slice(K_TOKEN.length + 1)); } catch (_) { return ""; }
  }

  function clearCookieToken() {
    document.cookie = K_TOKEN + "=; Max-Age=0; path=/";
    document.cookie = K_TOKEN + "=; Max-Age=0; path=/; domain=.yoph-kill.github.io";
  }

  const state = {
    q: "",
    tab: "web",
    page: 1,
    ai: false,
    token: "",
    user: null,
    themeMode: "system",
  };
  try { state.token = cookieToken() || localStorage.getItem(K_TOKEN) || ""; } catch (_) { state.token = cookieToken() || ""; }
  if (state.token) { try { localStorage.setItem(K_TOKEN, state.token); } catch (_) { /* private */ } }
  try { state.ai = localStorage.getItem(K_AI) === "1"; } catch (_) { state.ai = false; }
  try { state.themeMode = state.token ? (localStorage.getItem(K_THEME) || "system") : "system"; } catch (_) { state.themeMode = "system"; }

  const homeForm = $('[data-search="home"]');
  const resultsForm = $('[data-search="results"]');
  const homeInput = $("[data-input]", homeForm);
  const resultsInput = $("[data-input]", resultsForm);
  const modeButton = $("[data-mode]", homeForm);
  const modeIcon = $("[data-mode-icon]", homeForm);
  const tabs = $("[data-tabs]");
  const results = $("[data-results]");
  const count = $("[data-count]");
  const note = $("[data-note]");
  const pager = $("[data-pager]");
  const accountFace = $("[data-account-face]");
  const widgets = $("[data-widgets]");

  const esc = (value) => String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const displayUrl = (url) => {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "");
      const path = u.pathname === "/" ? "" : u.pathname;
      return host + path + (u.search || "");
    } catch (_) { return String(url || ""); }
  };

  /* The home bar wears the Yophuim mark from the favicon, not a magnifier. */
  const ICON_MARK = '<img src="favicon.png" alt="" width="18" height="18">';
  const ICON_SPARKLE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 2.4l1.95 5.65L19.6 10l-5.65 1.95L12 17.6l-1.95-5.65L4.4 10l5.65-1.95z"/></svg>';
  const ICON_PERSON = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.4 3.5-5.5 7-5.5s6.2 2.1 7 5.5"/></svg>';

  /* theme ------------------------------------------------------------------ */
  function paintThemeMeta() {
    const dark = document.documentElement.dataset.theme === "dark";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#131314" : "#ffffff");
  }

  function applyTheme(mode) {
    state.themeMode = mode || "system";
    const dark = state.themeMode === "dark" ||
      (state.themeMode !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    paintThemeMeta();
  }

  try {
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (state.themeMode === "system") applyTheme("system");
    });
  } catch (_) { /* older browser */ }

  /* account ---------------------------------------------------------------- */
  async function authCall(action, body = {}, token = "") {
    const headers = { "Content-Type": "text/plain;charset=utf-8" };
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(AUTH, {
      method: "POST",
      headers,
      body: JSON.stringify(Object.assign({}, body, { action })),
      redirect: "follow",
    });
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (data && data.error) {
      const err = new Error(data.error.message || "That did not work.");
      err.code = data.error.code;
      throw err;
    }
    if (!res.ok) throw new Error("Yoph Cloud answered " + res.status + ".");
    return data || {};
  }

  function forgetToken() {
    state.token = "";
    state.user = null;
    try { localStorage.removeItem(K_TOKEN); localStorage.removeItem(K_USER); } catch (_) { /* private */ }
    clearCookieToken();
  }

  async function avatarImage(ref) {
    const value = String(ref || "");
    if (/^data:image\//i.test(value)) return value;
    if (/^https?:\/\//i.test(value)) return value;
    const match = value.match(/^file:(f_[a-z0-9]+)$/i);
    if (!match) return "";
    const id = match[1];
    try { const kept = localStorage.getItem("yoph.avatar." + id); if (kept) return kept; } catch (_) { /* private */ }
    try {
      const data = await authCall("files.get", { ids: [id] }, state.token);
      const hit = (data.files || [])[0];
      const content = hit && /^data:image\//i.test(String(hit.content || "")) ? String(hit.content) : "";
      if (content) { try { localStorage.setItem("yoph.avatar." + id, content); } catch (_) { /* full */ } }
      return content;
    } catch (_) { return ""; }
  }

  async function paintAccount() {
    if (!accountFace) return;
    if (!state.user) {
      accountFace.innerHTML = ICON_PERSON;
      accountFace.style.background = "";
      accountFace.style.color = "";
      return;
    }
    const avatar = state.user.avatar || {};
    const name = String(state.user.displayName || state.user.username || "?").trim();
    const face = avatar.emoji && avatar.emoji !== "?" ? avatar.emoji : (name.charAt(0).toUpperCase() || "?");
    const ref = avatar.image || state.user.avatarPicture || "";
    const image = ref ? await avatarImage(ref) : "";
    accountFace.style.background = avatar.color || "var(--accent)";
    accountFace.style.color = "#fff";
    if (image) {
      accountFace.innerHTML = '<span class="account-fallback">' + esc(face) + '</span><img class="account-photo" src="' + esc(image) + '" alt="" onerror="this.remove()">';
    } else {
      accountFace.textContent = face;
    }
  }

  async function bootAccount() {
    if (!state.token) { paintAccount(); applyTheme("system"); return; }
    try {
      const session = await authCall("auth.session", {}, state.token);
      state.user = session.user || null;
      paintAccount();
    } catch (err) {
      if (err.code === 401) { forgetToken(); paintAccount(); applyTheme("system"); return; }
      paintAccount();
    }
    try {
      const data = await authCall("settings.get", {}, state.token);
      const prefs = data && data.settings && data.settings.prefs;
      applyTheme((prefs && prefs.theme) || "system");
    } catch (_) {
      applyTheme(state.themeMode || "system");
    }
  }

  /* AI mode ---------------------------------------------------------------- */
  function paintAI() {
    if (!modeButton || !modeIcon) return;
    modeIcon.innerHTML = state.ai ? ICON_SPARKLE : ICON_MARK;
    modeIcon.title = state.ai ? "Ask Yoph AI" : "Search";
    modeButton.classList.toggle("on", state.ai);
    modeButton.setAttribute("aria-pressed", String(state.ai));
    modeButton.title = state.ai ? "Exit AI mode" : "Ask Yoph AI instead of searching";
    modeButton.textContent = state.ai ? "\u00d7" : "AI mode";
    homeInput.placeholder = state.ai ? "Ask Yoph AI" : "Search the web";
    document.body.classList.toggle("ai-mode", state.ai);
  }

  /* The AI tab is not a lens: it hands the query to Yoph AI in the suite,
     exactly as if the person had switched AI mode on before searching. */
  function openAi(query) {
    const q = String(query || "").trim();
    if (!q) return;
    window.open(AI_PAGE + "?ask=" + encodeURIComponent(q), "_blank", "noopener");
  }

  /* URL -------------------------------------------------------------------- */
  function readParams() {
    const params = new URLSearchParams(location.search);
    state.q = (params.get("q") || "").trim();
    const tab = params.get("tab");
    state.tab = TABS.includes(tab) ? tab : "web";
    state.page = Math.max(1, Math.min(10, parseInt(params.get("page") || "1", 10) || 1));
  }

  function go(query, tab, page) {
    const q = String(query || "").trim();
    if (!q) return;
    const params = new URLSearchParams();
    params.set("q", q);
    if (tab && tab !== "web") params.set("tab", tab);
    if (page && page > 1) params.set("page", String(page));
    location.href = location.pathname + "?" + params.toString();
  }

  /* results ---------------------------------------------------------------- */
  function showNote(message) {
    note.hidden = false;
    note.textContent = message;
  }

  function hideNote() {
    note.hidden = true;
    note.textContent = "";
  }

  function resultItem(row) {
    return '<article class="result">' +
      '<h2 class="result-title"><a href="' + esc(row.href || row.url) + '" target="_blank" rel="noopener">' + esc(row.title || row.url) + "</a></h2>" +
      '<div class="result-url">' + esc(displayUrl(row.url)) + "</div>" +
      (row.snippet ? '<p class="result-snippet">' + esc(row.snippet) + "</p>" : "") +
      "</article>";
  }

  function imageCard(row) {
    return '<a class="image-card" href="' + esc(row.url) + '" target="_blank" rel="noopener">' +
      '<img src="' + esc(row.image || row.url) + '" alt="' + esc(row.title || "image") + '" loading="lazy" onerror="this.closest(\'.image-card\').remove()">' +
      '<span class="image-title">' + esc(row.title || "Untitled") + "</span></a>";
  }

  function renderPager(more) {
    const show = state.page > 1 || more;
    pager.hidden = !show;
    if (!show) { pager.innerHTML = ""; return; }
    pager.innerHTML =
      '<button type="button" class="page-button" data-page="' + (state.page - 1) + '"' + (state.page <= 1 ? " disabled" : "") + ">Previous</button>" +
      '<span class="page-now">Page ' + state.page + "</span>" +
      '<button type="button" class="page-button" data-page="' + (state.page + 1) + '"' + (more ? "" : " disabled") + ">Next</button>";
  }

  function render(data) {
    hideNote();
    const rows = Array.isArray(data.results) ? data.results : [];
    count.textContent = rows.length
      ? rows.length + " result" + (rows.length === 1 ? "" : "s") + " for \u201c" + state.q + "\u201d"
      : "No results for \u201c" + state.q + "\u201d";
    if (!rows.length) {
      results.innerHTML = "";
      showNote(data.note || "Nothing answered to that. Try a broader word.");
    } else if (state.tab === "images") {
      results.innerHTML = '<div class="images">' + rows.map(imageCard).join("") + "</div>";
    } else {
      results.innerHTML = rows.map(resultItem).join("");
    }
    renderPager(Boolean(data.more));
  }

  const braveCache = new Map();

  async function braveSearch(query, page = 1) {
    const key = query.toLowerCase() + "|" + page;
    if (braveCache.has(key)) return braveCache.get(key);
    let failure = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const offset = page > 1 ? "&offset=" + (page - 1) : "";
      const target = "https://search.brave.com/search?q=" + encodeURIComponent(query) + offset + (attempt ? "&_=" + Date.now() : "");
      try {
        const res = await fetch(BRAVE_PROXY + target, {
          headers: { "X-Return-Format": "html", Accept: "text/html" },
        });
        if (!res.ok) throw new Error("Brave answered " + res.status + ".");
        const doc = new DOMParser().parseFromString(await res.text(), "text/html");
        const rows = [];
        const seen = new Set();
        for (const block of doc.querySelectorAll('div.snippet[data-type="web"]')) {
          const urlText = (block.querySelector(".snippet-url") || {}).textContent || "";
          const url = urlText.replace(/\u203a/g, "/").replace(/\s+/g, "");
          if (!/^https?:\/\//i.test(url) || url.includes("\u2026") || seen.has(url)) continue;
          seen.add(url);
          const anchor = block.querySelector('a[href^="/go/"]');
          const redirect = anchor ? "https://search.brave.com" + anchor.getAttribute("href") : "";
          const ambiguous = urlText.split("\u203a").slice(1).some((part) => /\s/.test(part.trim()));
          const titleEl = block.querySelector(".search-snippet-title");
          const title = String((titleEl && (titleEl.getAttribute("title") || titleEl.textContent)) || "").trim();
          const snippetEl = block.querySelector(".generic-snippet .content");
          let snippet = String(snippetEl ? snippetEl.textContent : "").replace(/\s+/g, " ").trim();
          snippet = snippet.replace(/^(?:\d+\s+(?:minute|hour|day|week|month|year)s?\s+ago|\w+\s+\d{1,2},\s+\d{4})\s*[-\u2013]\s*/i, "");
          rows.push({ title: title || url, url, href: ambiguous && redirect ? redirect : url, snippet: snippet.slice(0, 320), source: "Brave" });
          if (rows.length >= 24) break;
        }
        if (rows.length) {
          const data = { results: rows, more: rows.length >= 10 };
          braveCache.set(key, data);
          return data;
        }
        failure = new Error("Brave did not return web results.");
      } catch (err) {
        failure = err;
        if (err && /answered 429/.test(err.message)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    throw new Error((failure && failure.message ? failure.message : "Brave did not answer.") + " Try again in a moment.");
  }

  const dogpileCache = new Map();

  const plain = (value) => {
    const holder = document.createElement("div");
    holder.innerHTML = String(value == null ? "" : value);
    return (holder.textContent || "").replace(/\s+/g, " ").trim();
  };

  const dogpileRows = (data, depth = 0) => {
    if (!data || typeof data !== "object" || depth > 3) return [];
    if (Array.isArray(data)) return data.some((item) => item && (item.clickUrl || item.url)) ? data : [];
    for (const key of ["results", "web", "organic", "items"]) {
      const found = dogpileRows(data[key], depth + 1);
      if (found.length) return found;
    }
    for (const value of Object.values(data)) {
      const found = dogpileRows(value, depth + 1);
      if (found.length) return found;
    }
    return [];
  };

  async function dogpileSearch(query, page = 1) {
    const key = query.toLowerCase() + "|" + page;
    if (dogpileCache.has(key)) return dogpileCache.get(key);
    const res = await fetch(DOGPILE_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ q: query, page, qadf: "moderate" }),
    });
    if (!res.ok) throw new Error("Dogpile answered " + res.status + ".");
    const data = await res.json().catch(() => null);
    const rows = [];
    const seen = new Set();
    for (const item of dogpileRows(data)) {
      const url = String(item.clickUrl || item.url || "");
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      rows.push({
        title: plain(item.title) || displayUrl(url),
        url,
        href: url,
        snippet: plain(item.description).slice(0, 320),
        source: "Dogpile",
      });
      if (rows.length >= 24) break;
    }
    if (!rows.length) throw new Error("Dogpile did not return web results.");
    const out = { results: rows, more: rows.length >= 10 };
    dogpileCache.set(key, out);
    return out;
  }

  async function workerWebSearch(query, page) {
    const params = new URLSearchParams({ q: query, tab: "web", page: String(page) });
    const res = await fetch(API + "/api/search?" + params.toString(), { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || "The backup search answered " + res.status + ".");
    if (!data || !Array.isArray(data.results) || !data.results.length) {
      throw new Error("The backup search did not return web results.");
    }
    return data;
  }

  async function webSearch(query, page) {
    const failures = [];
    for (const lens of [braveSearch, dogpileSearch, workerWebSearch]) {
      try {
        return await lens(query, page);
      } catch (err) {
        failures.push(String((err && err.message) || "did not answer").replace(/\s*Try again in a moment\.?$/i, ""));
      }
    }
    throw new Error(failures[0] + " The backup searches did not answer either. Try again in a moment.");
  }

  async function run() {
    document.body.classList.add("busy");
    hideNote();
    results.innerHTML = "";
    count.textContent = "Searching\u2026";
    pager.hidden = true;
    try {
      let data;
      if (state.tab === "web") {
        data = await webSearch(state.q, state.page);
      } else {
        const params = new URLSearchParams({ q: state.q, tab: state.tab, page: String(state.page) });
        const res = await fetch(API + "/api/search?" + params.toString(), { headers: { Accept: "application/json" } });
        data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || "The search did not answer.");
      }
      render(data || {});
    } catch (err) {
      count.textContent = "";
      showNote(err.message || "The search did not answer. Try again.");
    } finally {
      document.body.classList.remove("busy");
    }
  }

  function showPage() {
    const onResults = state.q !== "";
    document.documentElement.dataset.page = onResults ? "results" : "home";
    document.title = onResults ? state.q + " \u2014 Yoph Search" : "Yoph Search";
    if (!onResults) {
      widgets.hidden = true;
      widgets.innerHTML = "";
      setTimeout(() => homeInput.focus(), 30);
      return;
    }
    resultsInput.value = state.q;
    $$("[data-tab]", tabs).forEach((button) => {
      const on = button.dataset.tab === state.tab;
      button.classList.toggle("on", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    runWidgets(state.q);
    run();
  }

  /* events ----------------------------------------------------------------- */
  homeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = homeInput.value.trim();
    if (!q) return;
    if (state.ai) {
      window.open(AI_PAGE + "?ask=" + encodeURIComponent(q), "_blank", "noopener");
      return;
    }
    go(q, "web", 1);
  });

  resultsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = resultsInput.value.trim();
    if (!q) return;
    go(q, state.tab, 1);
  });

  $("[data-search-submit]", resultsForm).addEventListener("click", () => resultsForm.requestSubmit());
  modeIcon.addEventListener("click", () => homeForm.requestSubmit());
  modeButton.addEventListener("click", () => {
    state.ai = !state.ai;
    try { localStorage.setItem(K_AI, state.ai ? "1" : "0"); } catch (_) { /* private */ }
    paintAI();
    homeInput.focus();
  });

  tabs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tab]");
    if (!button) return;
    if (button.dataset.tab === "ai") {
      if (state.q) { openAi(state.q); return; }
      /* On the blank home page there is no query to hand over yet, so the tab
         becomes the same AI switch as the one inside the bar. */
      state.ai = true;
      try { localStorage.setItem(K_AI, "1"); } catch (_) { /* private */ }
      paintAI();
      homeInput.focus();
      return;
    }
    go(state.q, button.dataset.tab, 1);
  });

  pager.addEventListener("click", (event) => {
    const button = event.target.closest("[data-page]");
    if (!button || button.disabled) return;
    go(state.q, state.tab, parseInt(button.dataset.page, 10) || 1);
  });

  /* widgets ---------------------------------------------------------------- */
  /* A few searches have an answer that fits above the results: the weather
     for a place, or a translation. The keywords are the whole switch; a
     search that does not match costs nothing. */
  const WEATHER_WORDS = /\b(weather|forecast|temperature|temp|rain|raining|snow|snowing|sunny|wind|windy|humidity|climate)\b/i;
  const TRANSLATE_WORDS = /\b(translate|translation|how do you say|what is .+ in (?:spanish|french|german|italian|portuguese|dutch|japanese|korean|chinese|russian|arabic|hindi|turkish|polish|swedish|greek|hebrew|thai|vietnamese))\b/i;
  const WEATHER_CODE = {
    0: ["Clear sky", "\u2600\ufe0f"], 1: ["Mostly clear", "\ud83c\udf24\ufe0f"], 2: ["Partly cloudy", "\u26c5"],
    3: ["Overcast", "\u2601\ufe0f"], 45: ["Fog", "\ud83c\udf2b\ufe0f"], 48: ["Rime fog", "\ud83c\udf2b\ufe0f"],
    51: ["Light drizzle", "\ud83c\udf26\ufe0f"], 53: ["Drizzle", "\ud83c\udf26\ufe0f"], 55: ["Heavy drizzle", "\ud83c\udf26\ufe0f"],
    61: ["Light rain", "\ud83c\udf27\ufe0f"], 63: ["Rain", "\ud83c\udf27\ufe0f"], 65: ["Heavy rain", "\ud83c\udf27\ufe0f"],
    71: ["Light snow", "\ud83c\udf28\ufe0f"], 73: ["Snow", "\ud83c\udf28\ufe0f"], 75: ["Heavy snow", "\u2744\ufe0f"],
    80: ["Showers", "\ud83c\udf26\ufe0f"], 81: ["Showers", "\ud83c\udf26\ufe0f"], 82: ["Heavy showers", "\u26c8\ufe0f"],
    95: ["Thunderstorm", "\u26c8\ufe0f"], 96: ["Thunderstorm", "\u26c8\ufe0f"], 99: ["Thunderstorm", "\u26c8\ufe0f"],
  };
  const LANGUAGES = {
    english: "en", spanish: "es", french: "fr", german: "de", italian: "it", portuguese: "pt",
    dutch: "nl", polish: "pl", russian: "ru", ukrainian: "uk", turkish: "tr", arabic: "ar",
    persian: "fa", hindi: "hi", bengali: "bn", urdu: "ur", chinese: "zh", mandarin: "zh",
    japanese: "ja", korean: "ko", vietnamese: "vi", thai: "th", indonesian: "id", malay: "ms",
    filipino: "tl", swahili: "sw", romanian: "ro", swedish: "sv", danish: "da", finnish: "fi",
    czech: "cs", greek: "el", hungarian: "hu",
  };

  function weatherPlace(query) {
    const text = String(query || "").replace(/\b(?:weather|forecast|temperature|temp|rain|raining|snow|snowing|sunny|wind|windy|humidity|climate)\b/gi, " ")
      .replace(/\b(today|tomorrow|tonight|this week|now|currently|please)\b/gi, " ");
    const cleaned = text
      .replace(/^\s*(?:how(?:'s| is)|what(?:'s| is)?|will it|is it|does it)\s+(?:(?:going to|gonna)\s+)?(?:be\s+)?/i, " ")
      .replace(/^\s*the\s+/i, " ")
      .replace(/\blike\b/gi, " ")
      .replace(/^\s*(?:in|for|at|of)\s+/i, " ")
      .replace(/[?!.]+$/, "")
      .replace(/\s+/g, " ").trim();
    return cleaned.slice(0, 60);
  }

  function translateRequest(query) {
    const text = String(query || "").trim();
    let match = text.match(/\btranslate\s+(.+?)\s+(?:to|into)\s+([a-z]+)\b/i);
    if (!match) match = text.match(/\bhow do you say\s+(.+?)\s+in\s+([a-z]+)\b/i);
    if (!match) match = text.match(/\bwhat is\s+(.+?)\s+in\s+([a-z]+)\b/i);
    if (!match) return null;
    const source = match[1].replace(/^["'\u201c]|["'\u201d]$/g, "").trim();
    const target = LANGUAGES[match[2].toLowerCase()];
    if (!source || !target) return null;
    return { text: source, target, label: match[2].replace(/^./, (c) => c.toUpperCase()) };
  }

  function widgetCard(inner) {
    return '<div class="widget">' + inner + "</div>";
  }

  async function weatherAt(latitude, longitude, placeName) {
    const params = new URLSearchParams({
      latitude: String(latitude), longitude: String(longitude),
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
      timezone: "auto", forecast_days: "4",
    });
    const res = await fetch(WEATHER_API + "?" + params.toString());
    if (!res.ok) throw new Error("The weather did not answer.");
    const data = await res.json().catch(() => null);
    if (!data || !data.current) throw new Error("The weather did not answer.");
    const now = data.current;
    const code = WEATHER_CODE[now.weather_code] || ["Weather", "\ud83c\udf21\ufe0f"];
    const days = (data.daily && data.daily.time ? data.daily.time : []).map((day, index) => {
      const info = WEATHER_CODE[(data.daily.weather_code || [])[index]] || ["", ""];
      const max = Math.round((data.daily.temperature_2m_max || [])[index]);
      const min = Math.round((data.daily.temperature_2m_min || [])[index]);
      const label = new Date(day + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" });
      return '<div class="weather-day"><span class="weather-day-name">' + esc(label) + "</span>"
        + '<span class="weather-day-icon" aria-hidden="true">' + info[1] + "</span>"
        + '<span class="weather-day-temp">' + max + "\u00b0 <em>" + min + "\u00b0</em></span></div>";
    }).join("");
    return widgetCard(
      '<div class="widget-head"><span class="widget-kicker">Weather</span><span class="widget-place">' + esc(placeName || "Current location") + "</span></div>"
      + '<div class="weather-now"><span class="weather-icon" aria-hidden="true">' + code[1] + "</span>"
      + '<span class="weather-temp">' + Math.round(now.temperature_2m) + "\u00b0</span>"
      + '<span class="weather-copy"><b>' + esc(code[0]) + "</b><span>Feels like " + Math.round(now.apparent_temperature) + "\u00b0 \u00b7 Wind " + Math.round(now.wind_speed_10m) + " km/h</span></span></div>"
      + '<div class="weather-days">' + days + "</div>"
      + '<a class="widget-link" href="https://yoph-kill.github.io/yoph-tools/weather.html" target="_blank" rel="noopener">Open full forecast</a>'
    );
  }

  async function weatherWidget(place) {
    const geoRes = await fetch(WEATHER_GEO + "?name=" + encodeURIComponent(place) + "&count=1&language=en&format=json");
    const geo = await geoRes.json().catch(() => null);
    const hit = geo && Array.isArray(geo.results) ? geo.results[0] : null;
    if (!hit) throw new Error("That place was not found.");
    return weatherAt(hit.latitude, hit.longitude, [hit.name, hit.country].filter(Boolean).join(", "));
  }

  /* A bare "weather" asks for where the person is. The browser's location is
     the best answer; when it is refused, the network's rough city is enough
     for a forecast. */
  async function currentWeather() {
    const position = await new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        () => resolve(null),
        { timeout: 7000, maximumAge: 10 * 60 * 1000 },
      );
    });
    if (position) return weatherAt(position.lat, position.lon, "Current location");
    for (const url of ["https://ipwho.is/", "https://ipapi.co/json/"]) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        const lat = Number(data && data.latitude);
        const lon = Number(data && data.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        return weatherAt(lat, lon, [data.city || data.region, data.country || data.country_name].filter(Boolean).join(", "));
      } catch (_) { /* try the next one */ }
    }
    throw new Error("No location was available.");
  }

  async function translateWidget(request) {
    const params = new URLSearchParams({ q: request.text, langpair: "Autodetect|" + request.target });
    const res = await fetch(TRANSLATE_API + "?" + params.toString());
    if (!res.ok) throw new Error("The translation service did not answer.");
    const data = await res.json().catch(() => null);
    const translated = data && data.responseData && data.responseData.translatedText;
    if (!translated) throw new Error("No translation came back.");
    return widgetCard(
      '<div class="widget-head"><span class="widget-kicker">Translate to ' + esc(request.label) + '</span>'
      + '<button class="widget-copy" type="button" data-copy="' + esc(translated) + '">Copy</button></div>'
      + '<div class="translate-source">' + esc(request.text) + "</div>"
      + '<div class="translate-result">' + esc(translated) + "</div>"
    );
  }

  let widgetSeq = 0;

  async function runWidgets(query) {
    const seq = ++widgetSeq;
    widgets.innerHTML = "";
    widgets.hidden = true;
    const translation = TRANSLATE_WORDS.test(query) ? translateRequest(query) : null;
    const wantsWeather = !translation && WEATHER_WORDS.test(query);
    const place = wantsWeather ? weatherPlace(query) : "";
    if (!translation && !wantsWeather) return;
    widgets.hidden = false;
    widgets.innerHTML = '<div class="widget-loading">Looking that up\u2026</div>';
    try {
      const html = translation ? await translateWidget(translation)
        : place ? await weatherWidget(place) : await currentWeather();
      if (seq !== widgetSeq) return;
      widgets.innerHTML = html;
    } catch (err) {
      if (seq !== widgetSeq) return;
      widgets.hidden = true;
      widgets.innerHTML = "";
    }
  }

  widgets.addEventListener("click", async (event) => {
    const copy = event.target.closest("[data-copy]");
    if (!copy) return;
    try {
      await navigator.clipboard.writeText(copy.dataset.copy);
      copy.textContent = "Copied";
      setTimeout(() => { copy.textContent = "Copy"; }, 1600);
    } catch (_) { /* the clipboard can refuse */ }
  });

  /* Yophuim hands over its session when someone signs in or out. Reload so the
     account icon, theme and settings come from the new account. */
  window.addEventListener("yoph:session", (event) => {
    const next = String(event && event.detail && event.detail.token || "");
    if (next === state.token) return;
    location.reload();
  });

  /* the Yophuim invitation -------------------------------------------------- */
  function usingYophuim() {
    return /Yophuim\//i.test(navigator.userAgent) || /Electron\//i.test(navigator.userAgent);
  }

  function onDesktop() {
    return !/Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
      && (matchMedia("(min-width: 1000px)").matches || screen.width >= 1000);
  }

  function promoDismissed() {
    try {
      const at = Number(localStorage.getItem(K_PROMO) || 0);
      return at > 0 && Date.now() - at < 14 * 24 * 60 * 60 * 1000;
    } catch (_) { return false; }
  }

  function dismissPromo() {
    try { localStorage.setItem(K_PROMO, String(Date.now())); } catch (_) { /* private */ }
  }

  function showPromo() {
    if (usingYophuim() || !onDesktop() || promoDismissed()) return;
    if (document.querySelector(".promo-scrim")) return;
    const scrim = document.createElement("div");
    scrim.className = "promo-scrim";
    scrim.innerHTML = '<div class="promo" role="dialog" aria-modal="true" aria-labelledby="promo-title">'
      + '<button class="promo-close" type="button" aria-label="Close">\u00d7</button>'
      + '<div class="promo-mark" aria-hidden="true"><img src="favicon.png" alt="" width="34" height="34"></div>'
      + '<h2 id="promo-title">The browser built for Yoph</h2>'
      + '<p>Yophuim keeps your bookmarks, history and settings in your account, puts Yoph AI beside the page, and opens in a window made for this suite.</p>'
      + '<div class="promo-actions"><a class="promo-get" href="' + DOWNLOADS + '#yophuim" target="_blank" rel="noopener">Get Yophuim</a>'
      + '<button class="promo-later" type="button">Not now</button></div>'
      + "</div>";
    document.body.appendChild(scrim);
    const close = (remember) => {
      if (remember) dismissPromo();
      scrim.remove();
    };
    scrim.querySelector(".promo-close").addEventListener("click", () => close(true));
    scrim.querySelector(".promo-later").addEventListener("click", () => close(true));
    scrim.querySelector(".promo-get").addEventListener("click", () => close(true));
    scrim.addEventListener("click", (event) => { if (event.target === scrim) close(true); });
  }

  function maybePromo() {
    if (usingYophuim() || !onDesktop() || promoDismissed()) return;
    setTimeout(showPromo, 1400);
  }

  readParams();
  paintAI();
  paintAccount();
  bootAccount();
  showPage();
  maybePromo();
})();
