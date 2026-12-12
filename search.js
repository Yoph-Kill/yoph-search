/* Yoph Search — the browser half.
 *
 * The URL is the state: ?q= is the query, ?tab= is web|images|news and ?page=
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
  const TABS = ["web", "images", "news"];
  const K_TOKEN = "yoph.token";
  const K_USER = "yoph.user";
  const K_THEME = "yoph.theme";
  const K_AI = "yoph-search.aimode";

  const $ = (sel, scope = document) => scope.querySelector(sel);
  const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];

  const state = {
    q: "",
    tab: "web",
    page: 1,
    ai: false,
    token: "",
    user: null,
    themeMode: "system",
  };
  try { state.token = localStorage.getItem(K_TOKEN) || ""; } catch (_) { state.token = ""; }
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

  const ICON_SEARCH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.2 4.2"/></svg>';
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
    modeIcon.innerHTML = state.ai ? ICON_SPARKLE : ICON_SEARCH;
    modeIcon.title = state.ai ? "Ask Yoph AI" : "Search";
    modeButton.classList.toggle("on", state.ai);
    modeButton.setAttribute("aria-pressed", String(state.ai));
    modeButton.title = state.ai ? "Exit AI mode" : "Ask Yoph AI instead of searching";
    modeButton.textContent = state.ai ? "\u00d7" : "AI mode";
    homeInput.placeholder = state.ai ? "Ask Yoph AI" : "Search the web";
    document.body.classList.toggle("ai-mode", state.ai);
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

  function newsRow(row) {
    const meta = row.meta || row.source || "";
    return '<article class="news-row">' +
      '<h2><a href="' + esc(row.url) + '" target="_blank" rel="noopener">' + esc(row.title || row.url) + "</a></h2>" +
      (meta ? '<div class="news-meta">' + esc(meta) + "</div>" : "") +
      (row.snippet ? "<p>" + esc(row.snippet) + "</p>" : "") +
      "</article>";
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
    } else if (state.tab === "news") {
      results.innerHTML = '<div class="news">' + rows.map(newsRow).join("") + "</div>";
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
      setTimeout(() => homeInput.focus(), 30);
      return;
    }
    resultsInput.value = state.q;
    $$("[data-tab]", tabs).forEach((button) => {
      const on = button.dataset.tab === state.tab;
      button.classList.toggle("on", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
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
    go(state.q, button.dataset.tab, 1);
  });

  pager.addEventListener("click", (event) => {
    const button = event.target.closest("[data-page]");
    if (!button || button.disabled) return;
    go(state.q, state.tab, parseInt(button.dataset.page, 10) || 1);
  });

  readParams();
  paintAI();
  paintAccount();
  bootAccount();
  showPage();
})();
