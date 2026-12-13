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
    correctedFrom: "",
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

  const TRACKING_PARAMS = new Set([
    "msockid", "gclid", "fbclid", "mc_cid", "mc_eid", "cmpid", "oc",
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
    "at_medium", "at_campaign", "ref_src", "ref_url",
  ]);
  const MS_HOST = /(^|\.)(?:microsoft\.com|microsoft365\.com|msn\.com|bing\.com|office\.com|office\.net|live\.com|outlook\.com|windows\.com|windowsupdate\.com|microsoftonline\.com|sharepoint\.com|xbox\.com|azure\.com)$/i;
  const MS_QUERY = /\b(?:microsoft|windows(?:\s+(?:10|11|8|7|xp|vista|server|update|os|laptop|pc|computer|download|activation|key|iso|install|installer|defender|terminal|powershell|explorer|search|store|media|player|movie|photos|calendar|mail|copilot|365))?|msn|bing|outlook|excel|onedrive|sharepoint|xbox|azure|powerpoint|microsoft\s*365|office\s*365|microsoft\s*office|ms\s*office|office\s+(?:suite|app|software|install|download|update|login|365)|microsoft\s*word|ms\s*word|microsoft\s*teams|visual\s*studio|surface\s*(?:pro|laptop|book|go|hub)|copilot|internet\s*explorer|microsoft\s*edge)\b/i;

  function bingTarget(href) {
    const link = String(href || "").replace(/&amp;/g, "&");
    if (!/^https?:\/\//i.test(link)) return "";
    if (!/bing\.com\/ck\/a/i.test(link)) return link;
    const match = link.match(/[?&]u=a1([^&]+)/);
    if (!match) return "";
    const b64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    try { return atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)); } catch (_) { return ""; }
  }

  function cleanUrl(value) {
    const raw = String(value == null ? "" : value).replace(/&amp;/g, "&").trim();
    try {
      const url = new URL(raw);
      if (/(^|\.)bing\.com$/i.test(url.hostname)) {
        if (/\/news\/apiclick\.aspx$/i.test(url.pathname)) {
          const target = url.searchParams.get("url");
          if (target && /^https?:\/\//i.test(target)) return cleanUrl(target);
        }
        if (/^\/ck\/a/i.test(url.pathname)) {
          const target = bingTarget(raw);
          if (target) return cleanUrl(target);
        }
      }
      for (const key of [...url.searchParams.keys()]) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
      }
      url.hash = "";
      return url.toString();
    } catch (_) { return raw; }
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_) { return ""; }
  }

  /* Bing and other engines rank Microsoft-owned pages high for nearly every
     query. Keep them where they belong: when the query is not about Microsoft,
     demote them and drop them once enough independent results exist. */
  function rankResults(rows, query, keepMicrosoft = 2, allowMicrosoftFallback = true) {
    const list = Array.isArray(rows) ? rows : [];
    const aboutMicrosoft = MS_QUERY.test(String(query || ""));
    const seen = new Set();
    const cleaned = [];
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const url = cleanUrl(row.url || row.href || "");
      const href = cleanUrl(row.href || row.url || "") || url;
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      cleaned.push({ ...row, url, href });
    }
    if (aboutMicrosoft) return cleaned;
    const keep = [];
    const microsoft = [];
    for (const row of cleaned) {
      if (MS_HOST.test(hostOf(row.url))) microsoft.push(row);
      else keep.push(row);
    }
    const ranked = keep.length >= 5 ? keep : keep.concat(microsoft.slice(0, keepMicrosoft));
    if (ranked.length) return ranked;
    return allowMicrosoftFallback ? cleaned : [];
  }

  const displayUrl = (url) => {
    try {
      const u = new URL(cleanUrl(url));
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
    homeInput.placeholder = state.ai ? "Ask Yoph AI" : "Search or type a web address";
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

  /* spelling --------------------------------------------------------------- */
  /* Search queries are short, so a small map catches the typos people type
     most often. LanguageTool handles the rest, but only when it offers a
     single replacement; a list of guesses is more likely to mangle a name. */
  const COMMON_FIXES = {
    teh: "the", adn: "and", recieve: "receive", recieved: "received", recieving: "receiving",
    seperate: "separate", seperately: "separately", definately: "definitely", definatly: "definitely",
    occured: "occurred", occuring: "occurring", occurence: "occurrence", untill: "until",
    wich: "which", becuase: "because", becasue: "because", thier: "their", freind: "friend",
    freinds: "friends", beleive: "believe", belive: "believe", acheive: "achieve",
    acheived: "achieved", accomodate: "accommodate", accomodation: "accommodation",
    arguement: "argument", calender: "calendar", cemetary: "cemetery", comming: "coming",
    comitted: "committed", concious: "conscious", curiousity: "curiosity",
    enviroment: "environment", existance: "existence", familar: "familiar", finaly: "finally",
    goverment: "government", grammer: "grammar", happend: "happened", harrass: "harass",
    immediatly: "immediately", independant: "independent", knowlege: "knowledge",
    liason: "liaison", libary: "library", lisence: "license", maintainance: "maintenance",
    millenium: "millennium", neccessary: "necessary", necesary: "necessary",
    noticable: "noticeable", occassion: "occasion", occassionally: "occasionally",
    offical: "official", paralell: "parallel", particulary: "particularly", peice: "piece",
    posession: "possession", prefered: "preferred", priviledge: "privilege",
    probaly: "probably", probally: "probably", proffesional: "professional",
    publically: "publicly", questionaire: "questionnaire", realy: "really",
    reccomend: "recommend", recomend: "recommend", refered: "referred", relevent: "relevant",
    religous: "religious", remeber: "remember", responsability: "responsibility",
    rythm: "rhythm", schedual: "schedule", shedule: "schedule", similiar: "similar",
    sincerly: "sincerely", speach: "speech", succesful: "successful",
    successfull: "successful", suprise: "surprise", temprature: "temperature",
    tommorow: "tomorrow", tommorrow: "tomorrow", truely: "truly",
    unfortunatly: "unfortunately", wierd: "weird", writting: "writing",
    helo: "hello", wrld: "world", wrold: "world",
    wheather: "weather", weathr: "weather", londn: "london", lodon: "london", lndon: "london",
    gogle: "google", githb: "github", yotube: "youtube", wikipeda: "wikipedia",
    defintion: "definition", dictonary: "dictionary", currancy: "currency",
    curency: "currency", calclator: "calculator", transalte: "translate",
    sarch: "search", serch: "search", serach: "search",
  };
  const PROTECTED_QUERY = /\b(?:yoph\w*|openhands|github|cloudflare|electron|brave)\b/i;

  function fixCommonTypos(query) {
    return String(query || "").replace(/[A-Za-z][A-Za-z'’\-]*/g, (word) => {
      const fix = COMMON_FIXES[word.toLowerCase()];
      if (!fix) return word;
      if (word === word.toUpperCase()) return fix.toUpperCase();
      if (word[0] === word[0].toUpperCase()) return fix[0].toUpperCase() + fix.slice(1);
      return fix;
    });
  }

  async function languageToolFix(text) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch("https://api.languagetool.org/v2/check", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ text, language: "en-US" }),
        signal: controller.signal,
      });
      if (!res.ok) return text;
      const data = await res.json().catch(() => null);
      const matches = (data && Array.isArray(data.matches) ? data.matches : [])
        .filter((match) => match && match.rule && match.rule.issueType === "misspelling"
          && Array.isArray(match.replacements) && match.replacements.length === 1)
        .sort((a, b) => b.offset - a.offset);
      let fixed = text;
      for (const match of matches) {
        const original = text.slice(match.offset, match.offset + match.length);
        const replacement = String((match.replacements[0] && match.replacements[0].value) || "");
        if (original.length < 4 || !/[a-z]/i.test(original) || /[A-Z]/.test(original)) continue;
        if (!replacement || replacement.toLowerCase() === original.toLowerCase()) continue;
        if (!/^[A-Za-z][A-Za-z' -]*$/.test(replacement)) continue;
        fixed = fixed.slice(0, match.offset) + replacement + fixed.slice(match.offset + match.length);
      }
      return fixed;
    } catch (_) {
      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  const spellCache = new Map();

  async function correctQuery(query) {
    const original = String(query || "").trim();
    if (!original || original.length > 160 || /:\/\//.test(original) || PROTECTED_QUERY.test(original)) {
      return original;
    }
    const key = original.toLowerCase();
    if (spellCache.has(key)) return spellCache.get(key);
    const pending = (async () => {
      const common = fixCommonTypos(original);
      return languageToolFix(common);
    })();
    spellCache.set(key, pending);
    if (spellCache.size > 120) spellCache.delete(spellCache.keys().next().value);
    return pending;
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

  function resultItem(row, index) {
    return '<article class="result" style="--i:' + index + '">' +
      '<h2 class="result-title"><a href="' + esc(row.href || row.url) + '" target="_blank" rel="noopener">' + esc(row.title || row.url) + "</a></h2>" +
      '<div class="result-url">' + esc(displayUrl(row.url)) + "</div>" +
      (row.snippet ? '<p class="result-snippet">' + esc(row.snippet) + "</p>" : "") +
      "</article>";
  }

  function imageCard(row, index) {
    return '<a class="image-card" style="--i:' + index + '" href="' + esc(row.url) + '" target="_blank" rel="noopener">' +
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
    const corrected = state.correctedFrom
      ? " \u00b7 corrected from \u201c" + state.correctedFrom + "\u201d"
      : "";
    count.textContent = rows.length
      ? rows.length + " result" + (rows.length === 1 ? "" : "s") + " for \u201c" + state.q + "\u201d" + corrected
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
        const data = await lens(query, page);
        if (data && Array.isArray(data.results)) {
          data.results = rankResults(data.results, query, 2, true);
          data.more = Boolean(data.more && data.results.length >= 10);
        }
        return data;
      } catch (err) {
        failures.push(String((err && err.message) || "did not answer").replace(/\s*Try again in a moment\.?$/i, ""));
      }
    }
    throw new Error(failures[0] + " The backup searches did not answer either. Try again in a moment.");
  }

  /* A Wikipedia article in the top ten is more useful as the summary card
     than as one more blue link. The card is built first; if it fails, the
     result stays where it was. */
  function wikipediaTitle(row) {
    let url;
    try { url = new URL(String((row && (row.url || row.href)) || "")); } catch (_) { return ""; }
    if (!/(^|\.)wikipedia\.org$/i.test(url.hostname)) return "";
    if (!/^\/wiki\//.test(url.pathname)) return "";
    try { return decodeURIComponent(url.pathname.slice(6)).replace(/_/g, " ").trim(); } catch (_) { return ""; }
  }

  function wikipediaHit(rows) {
    for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
      const title = wikipediaTitle(rows[index]);
      if (title) return { index, title };
    }
    return null;
  }

  async function promoteWikipedia(data) {
    if (state.tab !== "web" || !Array.isArray(data.results)) return;
    const hit = wikipediaHit(data.results);
    if (!hit) return;
    try {
      const html = await wikiWidget(hit.title);
      if (!html) return;
      data.results = data.results.filter((row) => !wikipediaTitle(row));
      widgetSeq += 1;
      widgets.innerHTML = html;
      widgets.hidden = false;
    } catch (_) { /* leave the ordinary result in place */ }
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
      if (state.tab === "web") await promoteWikipedia(data || {});
      render(data || {});
    } catch (err) {
      count.textContent = "";
      showNote(err.message || "The search did not answer. Try again.");
    } finally {
      document.body.classList.remove("busy");
    }
  }

  async function showPage() {
    const onResults = state.q !== "";
    document.documentElement.dataset.page = onResults ? "results" : "home";
    if (!onResults) {
      document.title = "Yoph Search";
      widgets.hidden = true;
      widgets.innerHTML = "";
      setTimeout(() => homeInput.focus(), 30);
      return;
    }
    const original = state.q;
    const fixed = await correctQuery(original);
    if (state.q !== original) return;
    state.correctedFrom = fixed !== original ? original : "";
    state.q = fixed;
    document.title = fixed + " \u2014 Yoph Search";
    resultsInput.value = fixed;
    if (fixed !== original) {
      const params = new URLSearchParams(location.search);
      params.set("q", fixed);
      history.replaceState(null, "", location.pathname + "?" + params.toString());
    }
    $$("[data-tab]", tabs).forEach((button) => {
      const on = button.dataset.tab === state.tab;
      button.classList.toggle("on", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (state.tab === "web") {
      runWidgets(state.q);
    } else {
      widgetSeq += 1;
      widgets.hidden = true;
      widgets.innerHTML = "";
    }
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
  /* One detector decides whether a search has a direct answer. Explicit
     translate wins, then arithmetic, units, money, weather, time, a
     dictionary, news, crypto and finally a Wikipedia summary. A miss costs
     nothing, so a normal search still goes to the web. */
  const WEATHER_WORDS = /\b(weather|forecast|temperature|temp|rain|raining|snow|snowing|sunny|wind|windy|humidity)\b/i;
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
  const LANGUAGE_NAMES = Object.keys(LANGUAGES).sort((a, b) => b.length - a.length).join("|");

  const CURRENCY_ALIASES = {
    usd: "USD", dollar: "USD", dollars: "USD", buck: "USD", bucks: "USD", "$": "USD",
    eur: "EUR", euro: "EUR", euros: "EUR", "€": "EUR",
    gbp: "GBP", pound: "GBP", pounds: "GBP", sterling: "GBP", "£": "GBP",
    jpy: "JPY", yen: "JPY", "¥": "JPY",
    cad: "CAD", aud: "AUD", chf: "CHF", cny: "CNY", yuan: "CNY", rmb: "CNY",
    inr: "INR", rupee: "INR", rupees: "INR", brl: "BRL", real: "BRL", reais: "BRL",
    mxn: "MXN", peso: "MXN", pesos: "MXN", krw: "KRW", won: "KRW",
    sek: "SEK", nok: "NOK", dkk: "DKK", pln: "PLN", try: "TRY", zar: "ZAR",
    hkd: "HKD", sgd: "SGD", nzd: "NZD", rub: "RUB", ils: "ILS", thb: "THB",
    aed: "AED", sar: "SAR", php: "PHP", idr: "IDR", myr: "MYR", czk: "CZK",
  };
  const CURRENCY_SYMBOLS = {
    USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "¥", INR: "₹", KRW: "₩",
    BRL: "R$", MXN: "MX$", CAD: "C$", AUD: "A$", NZD: "NZ$", CHF: "CHF ",
    SEK: "kr ", NOK: "kr ", DKK: "kr ", PLN: "zł ", TRY: "₺", ZAR: "R ",
    HKD: "HK$", SGD: "S$", RUB: "₽", ILS: "₪", THB: "฿", AED: "AED ",
    SAR: "SAR ", PHP: "₱", IDR: "Rp ", MYR: "RM ", CZK: "Kč ",
  };
  const FIAT = new Set(Object.keys(CURRENCY_SYMBOLS));

  const UNIT_DATA = {
    mm: ["length", 0.001], cm: ["length", 0.01], m: ["length", 1], km: ["length", 1000],
    in: ["length", 0.0254], ft: ["length", 0.3048], yd: ["length", 0.9144],
    mi: ["length", 1609.344], nmi: ["length", 1852],
    mg: ["mass", 0.000001], g: ["mass", 0.001], kg: ["mass", 1], t: ["mass", 1000],
    oz: ["mass", 0.028349523125], lb: ["mass", 0.45359237], st: ["mass", 6.35029318],
    ton: ["mass", 907.18474],
    ml: ["volume", 0.001], l: ["volume", 1], tsp: ["volume", 0.00492892159],
    tbsp: ["volume", 0.0147867648], floz: ["volume", 0.0295735296],
    cup: ["volume", 0.2365882365], pt: ["volume", 0.473176473],
    qt: ["volume", 0.946352946], gal: ["volume", 3.785411784],
    mps: ["speed", 1], kph: ["speed", 0.277777778], mph: ["speed", 0.44704],
    knot: ["speed", 0.514444444], fps: ["speed", 0.3048],
    b: ["data", 1], kb: ["data", 1024], mb: ["data", 1048576],
    gb: ["data", 1073741824], tb: ["data", 1099511627776],
    sec: ["time", 1], min: ["time", 60], hour: ["time", 3600],
    day: ["time", 86400], week: ["time", 604800],
    sqm: ["area", 1], sqft: ["area", 0.09290304], sqyd: ["area", 0.83612736],
    acre: ["area", 4046.8564224], ha: ["area", 10000],
    c: ["temp", 1], f: ["temp", 1], k: ["temp", 1],
  };
  const UNIT_ALIASES = {
    millimetre: "mm", millimetres: "mm", millimeter: "mm", millimeters: "mm",
    centimetre: "cm", centimetres: "cm", centimeter: "cm", centimeters: "cm",
    metre: "m", metres: "m", meter: "m", meters: "m",
    kilometre: "km", kilometres: "km", kilometer: "km", kilometers: "km", kms: "km",
    inch: "in", inches: "in", foot: "ft", feet: "ft", yard: "yd", yards: "yd",
    mile: "mi", miles: "mi", nauticalmile: "nmi", nauticalmiles: "nmi",
    milligram: "mg", milligrams: "mg", gram: "g", grams: "g",
    kilogram: "kg", kilograms: "kg", kilo: "kg", kilos: "kg",
    tonne: "t", tonnes: "t", ton: "ton", tons: "ton",
    ounce: "oz", ounces: "oz", pound: "lb", pounds: "lb", lbs: "lb", poundmass: "lb", stone: "st", stones: "st",
    millilitre: "ml", millilitres: "ml", milliliter: "ml", milliliters: "ml",
    litre: "l", litres: "l", liter: "l", liters: "l",
    teaspoon: "tsp", teaspoons: "tsp", tablespoon: "tbsp", tablespoons: "tbsp",
    fluidounce: "floz", fluidounces: "floz", cup: "cup", cups: "cup",
    pint: "pt", pints: "pt", quart: "qt", quarts: "qt", gallon: "gal", gallons: "gal",
    "km/h": "kph", kph: "kph", kmh: "kph", kilometersperhour: "kph", kilometresperhour: "kph",
    mph: "mph", "mi/h": "mph", milesperhour: "mph",
    "m/s": "mps", mps: "mps", metrespersecond: "mps", meterspersecond: "mps",
    knot: "knot", knots: "knot", "ft/s": "fps", fps: "fps",
    byte: "b", bytes: "b", kilobyte: "kb", kilobytes: "kb", megabyte: "mb", megabytes: "mb",
    gigabyte: "gb", gigabytes: "gb", terabyte: "tb", terabytes: "tb",
    second: "sec", seconds: "sec", minute: "min", minutes: "min", hour: "hour", hours: "hour",
    day: "day", days: "day", week: "week", weeks: "week",
    squaremetre: "sqm", squaremetres: "sqm", squaremeter: "sqm", squaremeters: "sqm",
    squarefoot: "sqft", squarefeet: "sqft", squareyard: "sqyd", squareyards: "sqyd",
    hectare: "ha", hectares: "ha", acre: "acre", acres: "acre",
    celsius: "c", centigrade: "c", fahrenheit: "f", kelvin: "k",
  };
  const UNIT_LABELS = {
    mm: "mm", cm: "cm", m: "m", km: "km", in: "in", ft: "ft", yd: "yd", mi: "mi", nmi: "nmi",
    mg: "mg", g: "g", kg: "kg", t: "t", oz: "oz", lb: "lb", st: "st", ton: "ton",
    ml: "ml", l: "l", tsp: "tsp", tbsp: "tbsp", floz: "fl oz", cup: "cup",
    pt: "pt", qt: "qt", gal: "gal", mps: "m/s", kph: "km/h", mph: "mph", knot: "kn", fps: "ft/s",
    b: "B", kb: "KB", mb: "MB", gb: "GB", tb: "TB", sec: "sec", min: "min",
    hour: "hr", day: "day", week: "week", sqm: "m²", sqft: "ft²", sqyd: "yd²",
    acre: "ac", ha: "ha", c: "°C", f: "°F", k: "K",
  };

  const CRYPTO = {
    bitcoin: "bitcoin", btc: "bitcoin", ethereum: "ethereum", eth: "ethereum",
    solana: "solana", sol: "solana", dogecoin: "dogecoin", doge: "dogecoin",
    cardano: "cardano", ada: "cardano", ripple: "ripple", xrp: "ripple",
    litecoin: "litecoin", ltc: "litecoin", polkadot: "polkadot", dot: "polkadot",
    chainlink: "chainlink", link: "chainlink", avalanche: "avalanche-2", avax: "avalanche-2",
    tron: "tron", trx: "tron", shiba: "shiba-inu", shib: "shiba-inu",
    polygon: "matic-network", matic: "matic-network", stellar: "stellar", xlm: "stellar",
    cosmos: "cosmos", atom: "cosmos", near: "near", aptos: "aptos", apt: "aptos",
    arbitrum: "arbitrum", arb: "arbitrum", optimism: "optimism", op: "optimism",
    sui: "sui", toncoin: "the-open-network", ton: "the-open-network",
    uniswap: "uniswap", uni: "uniswap", pepe: "pepe",
  };
  const CRYPTO_NAMES = {
    bitcoin: "Bitcoin", ethereum: "Ethereum", solana: "Solana", dogecoin: "Dogecoin",
    cardano: "Cardano", ripple: "XRP", litecoin: "Litecoin", polkadot: "Polkadot",
    chainlink: "Chainlink", "avalanche-2": "Avalanche", tron: "TRON",
    "shiba-inu": "Shiba Inu", "matic-network": "Polygon", stellar: "Stellar",
    cosmos: "Cosmos", near: "NEAR", aptos: "Aptos", arbitrum: "Arbitrum",
    optimism: "Optimism", sui: "Sui", "the-open-network": "Toncoin",
    uniswap: "Uniswap", pepe: "Pepe",
  };

  const MATH_FUNCTIONS = {
    sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
    sin: Math.sin, cos: Math.cos, tan: Math.tan, log: Math.log10, ln: Math.log, exp: Math.exp,
  };
  const MATH_CONSTANTS = { pi: Math.PI, e: Math.E };

  function formatNumber(value) {
    if (!Number.isFinite(value)) return "Not a number";
    if (value !== 0 && (Math.abs(value) >= 1e15 || Math.abs(value) < 1e-7)) {
      return value.toExponential(8).replace(/\.?0+e/, "e");
    }
    const rounded = Math.round(value * 1e10) / 1e10;
    return String(rounded);
  }

  function timeAgo(value) {
    const then = Date.parse(value);
    if (!then) return "";
    const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (secs < 60) return "just now";
    const mins = Math.round(secs / 60);
    if (mins < 60) return mins + "m ago";
    const hours = Math.round(mins / 60);
    if (hours < 24) return hours + "h ago";
    const days = Math.round(hours / 24);
    if (days < 7) return days + "d ago";
    return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }

  function widgetCard(inner) {
    return '<div class="widget">' + inner + "</div>";
  }

  function formatMoney(value, code) {
    const symbol = CURRENCY_SYMBOLS[code] || code + " ";
    const digits = Math.abs(value) >= 100 ? 2 : 4;
    return symbol + Number(value).toLocaleString(undefined, {
      minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits,
    });
  }

  /* translation ------------------------------------------------------------ */
  function translateRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "").trim();
    if (!text) return null;
    let source = "";
    let targetName = "";
    let match = text.match(/\btranslate\s+(?:this\s+)?(?:to|into)\s+([a-z]+)\s*[:\-]?\s*(.+)$/i);
    if (match) { targetName = match[1]; source = match[2]; }
    if (!match) {
      match = text.match(/\btranslate\s+(.+?)\s+(?:to|into)\s+([a-z]+)\b/i);
      if (match) { source = match[1]; targetName = match[2]; }
    }
    if (!match) {
      match = text.match(/\bhow (?:do|would) you say\s+(.+?)\s+in\s+([a-z]+)\b/i);
      if (match) { source = match[1]; targetName = match[2]; }
    }
    if (!match) {
      match = text.match(/\bhow to say\s+(.+?)\s+in\s+([a-z]+)\b/i);
      if (match) { source = match[1]; targetName = match[2]; }
    }
    if (!match) {
      match = text.match(/\bwhat is\s+(.+?)\s+in\s+([a-z]+)\b/i);
      if (match) { source = match[1]; targetName = match[2]; }
    }
    if (!match) {
      match = text.match(new RegExp("^(.+?)\\s+(?:in|to|into)\\s+(" + LANGUAGE_NAMES + ")$", "i"));
      if (match) { source = match[1]; targetName = match[2]; }
    }
    source = String(source || "").replace(/^["'\u201c]|["'\u201d]$/g, "").trim();
    const target = LANGUAGES[String(targetName || "").toLowerCase()];
    if (!source || !target) return null;
    return { text: source, target, label: targetName.replace(/^./, (c) => c.toUpperCase()) };
  }

  async function translateWidget(request) {
    const params = new URLSearchParams({ q: request.text, langpair: "Autodetect|" + request.target });
    const res = await fetch(TRANSLATE_API + "?" + params.toString());
    if (!res.ok) throw new Error("The translation service did not answer.");
    const data = await res.json().catch(() => null);
    const translated = data && data.responseData && data.responseData.translatedText;
    if (!translated) throw new Error("No translation came back.");
    return widgetCard(
      '<div class="translate-source">' + esc(request.text) + "</div>"
      + '<div class="translate-result">' + esc(translated) + "</div>"
      + '<div class="widget-note">' + esc(request.label) + "</div>"
    );
  }

  /* calculator ------------------------------------------------------------- */
  function mathTokens(source) {
    const tokens = [];
    const text = String(source || "").replace(/\s+/g, "");
    let at = 0;
    while (at < text.length) {
      const rest = text.slice(at);
      const number = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
      if (number) { tokens.push({ type: "number", value: Number(number[0]) }); at += number[0].length; continue; }
      const name = rest.match(/^[a-z]+/i);
      if (name) { tokens.push({ type: "ident", value: name[0].toLowerCase() }); at += name[0].length; continue; }
      const ch = text[at];
      if ("+-*/^%(),".includes(ch)) { tokens.push({ type: ch }); at += 1; continue; }
      return null;
    }
    return tokens;
  }

  function evaluateMath(source) {
    const tokens = mathTokens(source);
    if (!tokens || !tokens.length) return null;
    let at = 0;
    const peek = () => tokens[at];
    const eat = (type) => { if (peek() && peek().type === type) { at += 1; return true; } return false; };
    function expression() {
      let value = term();
      while (peek() && (peek().type === "+" || peek().type === "-")) {
        const op = tokens[at++].type;
        const right = term();
        value = op === "+" ? value + right : value - right;
      }
      return value;
    }
    function term() {
      let value = power();
      while (peek() && (peek().type === "*" || peek().type === "/" || peek().type === "%")) {
        const op = tokens[at++].type;
        const right = power();
        if (op === "*") value *= right;
        else if (op === "/") value /= right;
        else value %= right;
      }
      return value;
    }
    function power() {
      const value = unary();
      if (eat("^")) return Math.pow(value, power());
      return value;
    }
    function unary() {
      if (eat("+")) return unary();
      if (eat("-")) return -unary();
      return primary();
    }
    function primary() {
      const token = peek();
      if (!token) throw new Error("missing");
      if (token.type === "number") { at += 1; return token.value; }
      if (token.type === "ident") {
        at += 1;
        const name = token.value;
        if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, name)) return MATH_CONSTANTS[name];
        if (MATH_FUNCTIONS[name]) {
          if (!eat("(")) throw new Error("missing (");
          const arg = expression();
          if (!eat(")")) throw new Error("missing )");
          return MATH_FUNCTIONS[name](arg);
        }
        throw new Error("unknown name");
      }
      if (eat("(")) {
        const value = expression();
        if (!eat(")")) throw new Error("missing )");
        return value;
      }
      throw new Error("unexpected");
    }
    try {
      const value = expression();
      return at === tokens.length ? value : null;
    } catch (_) { return null; }
  }

  function calculatorRequest(query) {
    let text = String(query || "").trim().replace(/[?!=]+\s*$/, "").trim();
    const keyword = /^(?:what(?:'s| is)|calculate|calc|compute|solve|evaluate|how much is|how many is)\b/i.test(text);
    text = text.replace(/^(?:what(?:'s| is)|calculate|calc|compute|solve|evaluate|how much is|how many is)\b\s*/i, "").trim();
    if (!text) return null;
    let expr = text
      .replace(/\bto the power of\b/gi, "^")
      .replace(/\bmultiplied by\b/gi, "*")
      .replace(/\bdivided by\b/gi, "/")
      .replace(/\bplus\b/gi, "+")
      .replace(/\bminus\b/gi, "-")
      .replace(/\btimes\b/gi, "*")
      .replace(/\bover\b/gi, "/")
      .replace(/\bmod(?:ulo)?\b/gi, "%")
      .replace(/\bsquared\b/gi, "^2")
      .replace(/\bcubed\b/gi, "^3")
      .replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/−/g, "-")
      .replace(/(\d)\s*[xX]\s*(\d)/g, "$1*$2")
      .replace(/(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+/gi, "($1/100)*")
      .replace(/(\d+(?:\.\d+)?)\s*%(?!\s*[\d(])/g, "($1/100)")
      .replace(/,/g, "")
      .replace(/\b(sqrt|abs|round|floor|ceil|sin|cos|tan|log|ln|exp)\s+([\d.]+|\([^)]*\))/gi, "$1($2)");
    if (!/\d/.test(expr)) return null;
    if (/^\d{4}-\d{1,2}(?:-\d{1,2})?$/.test(expr.trim())) return null;
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(expr.trim())) return null;
    const strong = /[+*/^()%]|sqrt|abs|round|floor|ceil|sin|cos|tan|log|ln|exp|pi/i.test(expr);
    const bareMinus = /^\s*-?\d+(?:\.\d+)?\s+-\s+\d+(?:\.\d+)?\s*$/.test(expr);
    if (!strong && !(keyword && /-/.test(expr)) && !bareMinus) return null;
    const result = evaluateMath(expr);
    if (result == null || !Number.isFinite(result)) return null;
    return { expression: text, result };
  }

  function calculatorWidget(request) {
    const value = formatNumber(request.result);
    return widgetCard(
      '<div class="calc-expression">' + esc(request.expression) + "</div>"
      + '<div class="calc-result">= ' + esc(value) + "</div>"
    );
  }

  /* units ------------------------------------------------------------------ */
  function unitKey(raw) {
    const text = String(raw || "").toLowerCase().replace(/[°º]/g, "").replace(/\./g, "")
      .replace(/\s+/g, " ").trim();
    const compact = text.replace(/\s+/g, "");
    return UNIT_ALIASES[text] || UNIT_ALIASES[compact] || (UNIT_DATA[compact] ? compact : "");
  }

  function unitRequest(query) {
    let text = String(query || "").trim().replace(/[?!.]+$/, "").replace(/,/g, "")
      .replace(/^(?:what is|what's|convert|how much is)\s+/i, "").trim();
    let amount = 0;
    let from = "";
    let to = "";
    let match = text.match(/^(-?\d+(?:\.\d+)?)\s*([a-z°/" ]+?)\s+(?:to|in|into|as)\s+([a-z°/" ]+?)$/i);
    if (match) {
      amount = Number(match[1]); from = match[2]; to = match[3];
    } else {
      match = text.match(/^how many\s+([a-z°/" ]+?)\s+(?:is|are)\s+(-?\d+(?:\.\d+)?)\s*([a-z°/" ]+?)$/i);
      if (match) { to = match[1]; amount = Number(match[2]); from = match[3]; }
    }
    if (!from || !to) return null;
    const a = unitKey(from);
    const b = unitKey(to);
    if (!a || !b || UNIT_DATA[a][0] !== UNIT_DATA[b][0]) return null;
    return { amount, from: a, to: b };
  }

  function convertUnit(value, from, to) {
    if (UNIT_DATA[from][0] === "temp") {
      const celsius = from === "c" ? value : from === "f" ? (value - 32) * 5 / 9 : value - 273.15;
      if (to === "c") return celsius;
      if (to === "f") return celsius * 9 / 5 + 32;
      return celsius + 273.15;
    }
    return value * UNIT_DATA[from][1] / UNIT_DATA[to][1];
  }

  function unitWidget(request) {
    const result = convertUnit(request.amount, request.from, request.to);
    const fromLabel = UNIT_LABELS[request.from];
    const toLabel = UNIT_LABELS[request.to];
    const one = formatNumber(convertUnit(1, request.from, request.to));
    const value = formatNumber(result) + " " + toLabel;
    return widgetCard(
      '<div class="convert-row"><span class="convert-value">' + esc(formatNumber(request.amount) + " " + fromLabel)
      + '</span><span class="convert-arrow" aria-hidden="true">→</span><span class="convert-value">' + esc(value) + "</span></div>"
      + '<div class="widget-note">1 ' + esc(fromLabel) + " = " + esc(one) + " " + esc(toLabel) + "</div>"
    );
  }

  /* money ------------------------------------------------------------------ */
  function currencyKey(raw) {
    const text = String(raw || "").toLowerCase().replace(/\./g, "").trim();
    return CURRENCY_ALIASES[text] || (FIAT.has(text.toUpperCase()) ? text.toUpperCase() : "");
  }

  function currencyRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "").replace(/,/g, "")
      .replace(/^(?:what is|what's|convert|how much is)\s+/i, "").trim();
    let amount = 1;
    let from = "";
    let to = "";
    let match = text.match(/^([$€£¥])\s*(-?\d+(?:\.\d+)?)?\s*(?:to|in|into)\s*([$€£¥])$/i);
    if (match) {
      amount = Number(match[2] || 1); from = currencyKey(match[1]); to = currencyKey(match[3]);
    } else {
      match = text.match(/^(-?\d+(?:\.\d+)?)?\s*([a-z]+)\s+(?:to|in|into)\s+([a-z]+)$/i);
      if (match) { amount = Number(match[1] || 1); from = currencyKey(match[2]); to = currencyKey(match[3]); }
    }
    if (!from || !to || from === to) return null;
    return { amount, from, to };
  }

  async function currencyWidget(request) {
    let rate = 1;
    let date = "";
    if (request.from !== request.to) {
      try {
        const res = await fetch("https://api.frankfurter.app/latest?from=" + request.from + "&to=" + request.to);
        if (!res.ok) throw new Error("rate");
        const data = await res.json();
        rate = data && data.rates ? Number(data.rates[request.to]) : NaN;
        date = data && data.date ? data.date : "";
      } catch (_) {
        const res = await fetch("https://open.er-api.com/v6/latest/" + request.from);
        if (!res.ok) throw new Error("The exchange rate service did not answer.");
        const data = await res.json().catch(() => null);
        rate = data && data.rates ? Number(data.rates[request.to]) : NaN;
        date = data && data.time_last_update_utc ? data.time_last_update_utc : "";
      }
    }
    if (!Number.isFinite(rate)) throw new Error("No exchange rate came back.");
    const result = request.amount * rate;
    const value = formatMoney(result, request.to);
    const rateText = "1 " + request.from + " = " + formatNumber(rate) + " " + request.to
      + (date ? " · " + new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
    return widgetCard(
      '<div class="money-row"><span class="money-from">' + esc(formatMoney(request.amount, request.from))
      + '</span><span class="convert-arrow" aria-hidden="true">→</span><span class="money-to">' + esc(value) + "</span></div>"
      + '<div class="widget-note">' + esc(rateText) + "</div>"
    );
  }

  /* weather ---------------------------------------------------------------- */
  function weatherPlace(query) {
    const text = String(query || "").replace(new RegExp(WEATHER_WORDS.source, "gi"), " ")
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

  function weatherRequest(query) {
    if (!WEATHER_WORDS.test(query)) return null;
    return { place: weatherPlace(query) };
  }

  async function weatherAt(latitude, longitude, placeName) {
    const params = new URLSearchParams({
      latitude: String(latitude), longitude: String(longitude),
      current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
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
    const sunrise = data.daily && data.daily.sunrise && data.daily.sunrise[0];
    const sunset = data.daily && data.daily.sunset && data.daily.sunset[0];
    const sun = sunrise && sunset
      ? '<div class="weather-sun">Sunrise ' + esc(new Date(sunrise).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))
        + " · Sunset " + esc(new Date(sunset).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })) + "</div>"
      : "";
    return widgetCard(
      '<div class="weather-place">' + esc(placeName || "Current location") + "</div>"
      + '<div class="weather-now"><span class="weather-icon" aria-hidden="true">' + code[1] + "</span>"
      + '<span class="weather-temp">' + Math.round(now.temperature_2m) + "\u00b0</span>"
      + '<span class="weather-copy"><b>' + esc(code[0]) + "</b><span>Feels like " + Math.round(now.apparent_temperature) + "\u00b0 \u00b7 Wind " + Math.round(now.wind_speed_10m) + " km/h</span></span></div>"
      + '<div class="weather-days">' + days + "</div>" + sun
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

  /* time ------------------------------------------------------------------- */
  function timeRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "");
    if (!/\btime\b/i.test(text)) return null;
    let place = text.replace(/^.*?\btime\b(?:\s+is\s+it)?(?:\s+(?:in|at))?\s*/i, "").trim();
    if (/^(?:now|today|here|locally)?$/i.test(place)) place = "";
    if (/\b(?:magazine|times|zone)\b/i.test(place)) return null;
    return { place: place.slice(0, 60) };
  }

  async function timeWidget(place) {
    let zone = "";
    let label = "Your time";
    if (place) {
      const geoRes = await fetch(WEATHER_GEO + "?name=" + encodeURIComponent(place) + "&count=1&language=en&format=json");
      const geo = await geoRes.json().catch(() => null);
      const hit = geo && Array.isArray(geo.results) ? geo.results[0] : null;
      if (!hit || !hit.timezone) throw new Error("That place was not found.");
      zone = hit.timezone;
      label = [hit.name, hit.country].filter(Boolean).join(", ");
    }
    const now = new Date();
    const clock = new Intl.DateTimeFormat(undefined, {
      timeZone: zone || undefined, hour: "numeric", minute: "2-digit", second: "2-digit",
    }).format(now);
    const day = new Intl.DateTimeFormat(undefined, {
      timeZone: zone || undefined, weekday: "long", day: "numeric", month: "long",
    }).format(now);
    let offset = "";
    try {
      offset = new Intl.DateTimeFormat("en-US", { timeZone: zone || undefined, timeZoneName: "short" })
        .formatToParts(now).find((part) => part.type === "timeZoneName").value;
    } catch (_) { offset = ""; }
    return widgetCard(
      '<div class="time-place">' + esc(label) + "</div>"
      + '<div class="time-clock">' + esc(clock) + "</div>"
      + '<div class="widget-note">' + esc(day) + (offset ? " · " + esc(offset) : "") + "</div>"
    );
  }

  /* date ------------------------------------------------------------------- */
  function dateRequest(query) {
    return /^(?:what(?:'s| is)?(?: the)?\s+)?(?:date|day)(?:\s+is\s+it)?(?:\s+today)?[?!.]*$/i.test(query.trim())
      || /^(?:today'?s\s+)?date[?!.]*$/i.test(query.trim());
  }

  function dateWidget() {
    const now = new Date();
    const day = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(now);
    const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(now);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    return widgetCard(
      '<div class="time-clock">' + esc(day) + "</div>"
      + '<div class="widget-note">' + esc(date) + (zone ? " · " + esc(zone) : "") + "</div>"
    );
  }

  /* dictionary ------------------------------------------------------------- */
  function dictionaryRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "").trim();
    let match = text.match(/^(?:define|definition of|meaning of)\s+(.+)$/i);
    if (!match) match = text.match(/^what does\s+(.+?)\s+mean$/i);
    if (!match) return null;
    const word = match[1].replace(/^["'\u201c]|["'\u201d]$/g, "").trim();
    return /^[a-z][a-z' -]{1,40}$/i.test(word) ? word : null;
  }

  async function dictionaryWidget(word) {
    const res = await fetch("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word));
    if (!res.ok) throw new Error("No dictionary entry came back.");
    const data = await res.json().catch(() => null);
    const entry = Array.isArray(data) ? data[0] : null;
    const meaning = entry && Array.isArray(entry.meanings) ? entry.meanings[0] : null;
    const definition = meaning && Array.isArray(meaning.definitions) ? meaning.definitions[0] : null;
    if (!entry || !definition) throw new Error("No dictionary entry came back.");
    const phonetic = entry.phonetic || ((entry.phonetics || []).find((item) => item.text) || {}).text || "";
    const example = definition.example
      ? '<div class="dict-example">\u201c' + esc(definition.example) + "\u201d</div>" : "";
    return widgetCard(
      '<div class="dict-word">' + esc(entry.word) + (phonetic ? '<span class="dict-phonetic">' + esc(phonetic) + "</span>" : "") + "</div>"
      + (meaning.partOfSpeech ? '<div class="dict-kind">' + esc(meaning.partOfSpeech) + "</div>" : "")
      + '<div class="dict-def">' + esc(definition.definition) + "</div>" + example
    );
  }

  /* news ------------------------------------------------------------------- */
  function newsRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "").trim();
    if (/^(?:the\s+)?(?:news|headlines|latest news|top news|breaking news|today'?s headlines)$/i.test(text)) {
      return { query: "" };
    }
    let match = text.match(/^(?:latest|top|breaking|today'?s)?\s*(?:news|headlines)\s+(?:about|on|for|from)\s+(.+)$/i);
    if (match) return { query: match[1].trim() };
    match = text.match(/^(.+?)\s+(?:news|headlines)$/i);
    if (match && !/^(?:good|bad|fake|latest|top|breaking)$/i.test(match[1].trim())) {
      return { query: match[1].trim() };
    }
    match = text.match(/^(?:what'?s|what is)\s+(?:happening|going on)\s+(?:in|with)\s+(.+)$/i);
    if (match) return { query: match[1].trim() };
    return null;
  }

  async function newsWidget(request) {
    const params = new URLSearchParams({ q: request.query, tab: "news", page: "1" });
    const res = await fetch(API + "/api/search?" + params.toString(), { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || "The news did not answer.");
    const rows = rankResults(data && Array.isArray(data.results) ? data.results : [], request.query, 0, false).slice(0, 5);
    if (!rows.length) throw new Error("No headlines came back.");
    const list = rows.map((row) => {
      const meta = [row.source, row.published ? timeAgo(row.published) : ""].filter(Boolean).join(" · ");
      return '<a class="news-item" href="' + esc(row.url) + '" target="_blank" rel="noopener">'
        + '<span class="news-title">' + esc(row.title) + "</span>"
        + (meta ? '<span class="news-meta">' + esc(meta) + "</span>" : "") + "</a>";
    }).join("");
    return widgetCard('<div class="news-list">' + list + "</div>");
  }

  /* crypto ----------------------------------------------------------------- */
  function cryptoRequest(query) {
    let text = String(query || "").trim().replace(/[?!.]+$/, "").replace(/,/g, "")
      .replace(/^(?:price of|how much is|what is|what's)\s+/i, "").trim();
    let match = text.match(/^([a-z0-9 ]+?)\s+(?:price|worth)(?:\s+(?:in|to)\s+([a-z]{3}))?$/i);
    if (!match) match = text.match(/^([a-z0-9]+)\s+(?:to|in)\s+([a-z]{3})$/i);
    if (!match) match = text.match(/^([a-z0-9 ]+)$/i);
    if (!match) return null;
    const coin = CRYPTO[match[1].trim().toLowerCase()];
    if (!coin) return null;
    const vs = match[2] && FIAT.has(match[2].toUpperCase()) ? match[2].toUpperCase() : "USD";
    return { coin, vs };
  }

  async function cryptoWidget(request) {
    const params = new URLSearchParams({
      ids: request.coin, vs_currencies: request.vs.toLowerCase(), include_24hr_change: "true",
    });
    const res = await fetch("https://api.coingecko.com/api/v3/simple/price?" + params.toString());
    if (!res.ok) throw new Error("The price service did not answer.");
    const data = await res.json().catch(() => null);
    const row = data && data[request.coin];
    const price = row && Number(row[request.vs.toLowerCase()]);
    if (!Number.isFinite(price)) throw new Error("No price came back.");
    const change = row[request.vs.toLowerCase() + "_24h_change"];
    const up = Number(change) >= 0;
    const changeText = Number.isFinite(Number(change))
      ? '<span class="crypto-change ' + (up ? "up" : "down") + '">' + (up ? "▲ " : "▼ ")
        + Math.abs(Number(change)).toFixed(2) + "% 24h</span>"
      : "";
    return widgetCard(
      '<div class="crypto-name">' + esc(CRYPTO_NAMES[request.coin] || request.coin) + "</div>"
      + '<div class="crypto-row"><span class="crypto-price">' + esc(formatMoney(price, request.vs)) + "</span>" + changeText + "</div>"
      + '<div class="widget-note">via CoinGecko</div>'
    );
  }

  /* Wikipedia -------------------------------------------------------------- */
  function wikiRequest(query) {
    const text = String(query || "").trim().replace(/[?!.]+$/, "").trim();
    const match = text.match(/^(?:who|what)\s+(?:is|are|was|were)\s+(.+)$/i)
      || text.match(/^(?:tell me about|wiki(?:pedia)?|about)\s+(.+)$/i);
    if (!match) return null;
    const subject = match[1].trim();
    return subject && subject.length <= 80 && /[a-z]/i.test(subject) ? subject : null;
  }

  async function wikiWidget(subject) {
    const params = new URLSearchParams({ q: subject, tab: "wiki", page: "1" });
    const res = await fetch(API + "/api/search?" + params.toString(), { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || "Wikipedia did not answer.");
    const answer = data && data.answer;
    if (!answer || !answer.text) throw new Error("No summary came back.");
    const image = answer.image
      ? '<img class="wiki-image" src="' + esc(answer.image) + '" alt="" loading="lazy" onerror="this.remove()">'
      : "";
    return widgetCard(
      '<div class="wiki-layout">' + image
      + '<div class="wiki-copy"><div class="wiki-title">' + esc(answer.title || subject) + "</div>"
      + '<div class="wiki-text">' + esc(answer.text) + "</div></div></div>"
      + (answer.url ? '<a class="widget-link" href="' + esc(answer.url) + '" target="_blank" rel="noopener">Read on Wikipedia</a>' : "")
    );
  }

  function widgetRequest(query) {
    const text = String(query || "").trim();
    if (!text) return null;
    const translation = translateRequest(text);
    if (translation) return { kind: "translate", request: translation };
    const calc = calculatorRequest(text);
    if (calc) return { kind: "calculator", request: calc };
    const unit = unitRequest(text);
    if (unit) return { kind: "unit", request: unit };
    const money = currencyRequest(text);
    if (money) return { kind: "currency", request: money };
    const news = newsRequest(text);
    if (news) return { kind: "news", query: news.query };
    const weather = weatherRequest(text);
    if (weather) return { kind: "weather", request: weather };
    const time = timeRequest(text);
    if (time) return { kind: "time", request: time };
    if (dateRequest(text)) return { kind: "date" };
    const dictionary = dictionaryRequest(text);
    if (dictionary) return { kind: "dictionary", word: dictionary };
    const crypto = cryptoRequest(text);
    if (crypto) return { kind: "crypto", request: crypto };
    const wiki = wikiRequest(text);
    if (wiki) return { kind: "wiki", query: wiki };
    return null;
  }

  let widgetSeq = 0;

  async function runWidgets(query) {
    const seq = ++widgetSeq;
    widgets.innerHTML = "";
    widgets.hidden = true;
    const intent = widgetRequest(query);
    if (!intent) return;
    widgets.hidden = false;
    widgets.innerHTML = '<div class="widget-loading">Looking that up\u2026</div>';
    try {
      let html = "";
      if (intent.kind === "calculator") html = calculatorWidget(intent.request);
      else if (intent.kind === "unit") html = unitWidget(intent.request);
      else if (intent.kind === "date") html = dateWidget();
      else if (intent.kind === "translate") html = await translateWidget(intent.request);
      else if (intent.kind === "currency") html = await currencyWidget(intent.request);
      else if (intent.kind === "weather") html = intent.request.place
        ? await weatherWidget(intent.request.place) : await currentWeather();
      else if (intent.kind === "time") html = await timeWidget(intent.request.place);
      else if (intent.kind === "dictionary") html = await dictionaryWidget(intent.word);
      else if (intent.kind === "news") html = await newsWidget({ query: intent.query });
      else if (intent.kind === "crypto") html = await cryptoWidget(intent.request);
      else if (intent.kind === "wiki") html = await wikiWidget(intent.query);
      if (seq !== widgetSeq) return;
      if (!html) { widgets.hidden = true; widgets.innerHTML = ""; return; }
      widgets.innerHTML = html;
    } catch (err) {
      if (seq !== widgetSeq) return;
      widgets.hidden = true;
      widgets.innerHTML = "";
    }
  }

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
