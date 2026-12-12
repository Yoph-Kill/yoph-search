/* Yoph Search — the browser half.
 *
 * The URL is the state: ?q= is the query, ?tab= is the lens, ?page= is the page.
 * Everything here reads those three, and writes them back on every action so a
 * search can be linked, bookmarked or sent to somebody else.
 *
 * Free lenses talk to the Yoph Search Worker. The Ask lens and the account
 * panel talk to the same Yoph Cloud account the rest of the suite uses.
 */
(() => {
  "use strict";

  const API = "https://yoph-search.yoph-tools.workers.dev";
  const AUTH = "https://yoph.yoph-tools.workers.dev/";
  const TABS = ["web", "images", "news", "wiki", "site", "ask"];
  const K_TOKEN = "yoph.token";
  const K_USER = "yoph.user";
  const K_RECENT = "yoph.search.recent";

  const $ = (sel, scope = document) => scope.querySelector(sel);
  const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];

  const state = {
    q: "",
    tab: "web",
    page: 1,
    token: localStorage.getItem(K_TOKEN) || "",
    user: null,
    busy: false,
  };
  try { state.user = JSON.parse(localStorage.getItem(K_USER) || "null"); } catch (_) { state.user = null; }

  const input = $("[data-input]");
  const form = $("[data-form]");
  const lenses = $("[data-lenses]");
  const results = $("[data-results]");
  const answerEl = $("[data-answer]");
  const emptyEl = $("[data-empty]");
  const noteEl = $("[data-note]");
  const dialog = $("[data-account]");
  const accountBody = $("[data-account-body]");

  const esc = (value) => String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const hostOf = (url) => {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_) { return ""; }
  };
  const initialOf = (user) => String(user.displayName || user.username || "?").trim().charAt(0).toUpperCase() || "?";

  /* ------------------------------------------------------------------ URL */

  function readParams() {
    const params = new URLSearchParams(location.search);
    const tab = params.get("tab");
    state.q = (params.get("q") || "").trim();
    state.tab = TABS.includes(tab) ? tab : "web";
    state.page = Math.max(1, Math.min(10, parseInt(params.get("page") || "1", 10) || 1));
  }

  function writeParams(push = true) {
    const params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.tab !== "web") params.set("tab", state.tab);
    if (state.page > 1) params.set("page", String(state.page));
    const query = params.toString();
    const url = location.pathname + (query ? "?" + query : "");
    history[push ? "pushState" : "replaceState"]({ q: state.q, tab: state.tab, page: state.page }, "", url);
  }

  /* ---------------------------------------------------------------- account */

  async function authCall(action, body = {}, token = "") {
    const headers = { "Content-Type": "text/plain;charset=utf-8" };
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(AUTH, { method: "POST", headers, body: JSON.stringify({ ...body, action }) });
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

  function saveSession(token, user, admin) {
    state.token = token || "";
    state.user = user || null;
    if (state.token) localStorage.setItem(K_TOKEN, state.token); else localStorage.removeItem(K_TOKEN);
    if (state.user) localStorage.setItem(K_USER, JSON.stringify(state.user)); else localStorage.removeItem(K_USER);
    syncAccountUI();
  }

  function clearSession() {
    saveSession("", null, false);
  }

  async function restore() {
    if (!state.token) { syncAccountUI(); return; }
    try {
      const data = await authCall("auth.session", {}, state.token);
      saveSession(state.token, data.user, data.admin);
    } catch (err) {
      if (err.code === 401) clearSession();
      else syncAccountUI();
    }
  }

  function syncAccountUI() {
    $$("[data-account-label]").forEach((el) => {
      if (!state.user) { el.textContent = "Sign in"; return; }
      const avatar = state.user.avatar || {};
      const face = avatar.emoji && avatar.emoji !== "?" ? avatar.emoji : initialOf(state.user);
      el.innerHTML = '<span class="avatar" style="width:22px;height:22px;font-size:.78rem;background:' + esc(avatar.color || "#6b8afd") + '">' + esc(face) + "</span> " + esc(state.user.displayName || state.user.username);
    });
    $$("[data-signout]").forEach((button) => { button.hidden = !state.user; });
  }

  function renderAccount() {
    if (!accountBody) return;
    if (state.user) {
      const avatar = state.user.avatar || {};
      const face = avatar.emoji && avatar.emoji !== "?" ? avatar.emoji : initialOf(state.user);
      accountBody.innerHTML =
        '<h2>' + esc(state.user.displayName || state.user.username) + "</h2>" +
        '<p class="sub">Signed in as @' + esc(state.user.username) + ".</p>" +
        '<div class="profile"><span class="avatar" style="background:' + esc(avatar.color || "#6b8afd") + '">' + esc(face) + "</span>" +
        "<div><strong>" + esc(state.user.displayName || state.user.username) + "</strong><span>@" + esc(state.user.username) + "</span></div></div>" +
        '<p class="sub">Ask and the search history belong to this account. The free lenses do not need it.</p>' +
        '<div class="account-actions"><button class="btn" type="button" data-history-clear>Clear search history</button>' +
        '<button class="btn ghost" type="button" data-signout>Sign out</button></div>';
    } else {
      accountBody.innerHTML =
        "<h2>Yoph account</h2>" +
        '<p class="sub">The same account used across the Yoph Suite. Sign in to use Ask and to keep a search history.</p>' +
        '<form data-auth-form>' +
        '<div class="field"><label for="a-user">Username</label><input id="a-user" name="username" autocomplete="username" required minlength="3" maxlength="24"></div>' +
        '<div class="field"><label for="a-pass">Password</label><input id="a-pass" name="password" type="password" autocomplete="current-password" required minlength="8"></div>' +
        '<p class="error" data-auth-error></p>' +
        '<button class="btn primary" type="submit" data-auth-submit>Sign in</button>' +
        '<p class="switch">No account? <a href="https://yoph-kill.github.io/yoph-tools/signup.html" target="_blank" rel="noopener">Create one at the Yoph Suite</a>, then sign in here.</p>' +
        "</form>";
    }
  }

  function openAccount() {
    if (!dialog) return;
    renderAccount();
    if (dialog.open) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  async function submitAuth(formEl) {
    const errorEl = $("[data-auth-error]", formEl);
    const submitEl = $("[data-auth-submit]", formEl);
    const username = String(formEl.username.value || "").trim();
    const password = String(formEl.password.value || "");
    const fail = (message) => { if (errorEl) errorEl.textContent = message; if (submitEl) submitEl.disabled = false; };
    if (!username || !password) return fail("Fill in your username and password.");
    if (password.length < 8) return fail("Passwords need at least 8 characters.");
    if (submitEl) { submitEl.disabled = true; submitEl.textContent = "Signing in…"; }
    try {
      const data = await authCall("auth.login", { username, password });
      saveSession(data.token, data.user, data.admin);
      renderAccount();
      if (dialog) dialog.close();
      if (state.tab === "ask" && state.q) run(false);
    } catch (err) {
      fail(err.message || "That did not work. Try again.");
      if (submitEl) submitEl.textContent = "Sign in";
    }
  }

  /* ---------------------------------------------------------------- history */

  function localRecent() {
    try {
      const rows = JSON.parse(localStorage.getItem(K_RECENT) || "[]");
      return Array.isArray(rows) ? rows.filter((row) => row && row.query) : [];
    } catch (_) { return []; }
  }

  function remember(query, tab) {
    const rows = localRecent().filter((row) => !(row.query === query && row.tab === tab));
    rows.unshift({ query, tab, at: Date.now() });
    localStorage.setItem(K_RECENT, JSON.stringify(rows.slice(0, 12)));
    if (state.token) {
      fetch(API + "/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + state.token },
        body: JSON.stringify({ query, tab }),
      }).catch(() => {});
    }
  }

  async function clearHistory() {
    localStorage.removeItem(K_RECENT);
    if (state.token) {
      try {
        await fetch(API + "/api/history", { method: "DELETE", headers: { Authorization: "Bearer " + state.token } });
      } catch (_) { /* local history is already gone */ }
    }
    if (!state.q) showEmpty();
  }

  async function signOut() {
    if (state.token) {
      try { await authCall("auth.logout", {}, state.token); } catch (_) { /* the token is going anyway */ }
    }
    clearSession();
    if (dialog && dialog.open) dialog.close();
    renderAccount();
    if (state.tab === "ask") showEmpty("ask");
  }

  /* ------------------------------------------------------------------ search */

  function syncLenses() {
    $$("[data-tab]", lenses).forEach((button) => {
      const on = button.dataset.tab === state.tab;
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function setBusy(value) {
    state.busy = value;
    const button = form && $("button[type=submit]", form);
    if (button) { button.disabled = value; button.textContent = value ? "Searching…" : "Search"; }
  }

  function hidePanels() {
    answerEl.hidden = true;
    answerEl.innerHTML = "";
    noteEl.hidden = true;
    noteEl.textContent = "";
    emptyEl.hidden = true;
  }

  function showNote(message) {
    noteEl.hidden = false;
    noteEl.textContent = message;
  }

  function renderAnswer(answer) {
    if (!answer || (!answer.text && !answer.title)) { answerEl.hidden = true; return; }
    answerEl.hidden = false;
    answerEl.innerHTML =
      '<p class="eyebrow">' + esc(answer.source || "instant answer") + "</p>" +
      (answer.title ? "<h2>" + esc(answer.title) + "</h2>" : "") +
      (answer.text ? "<p>" + esc(answer.text) + "</p>" : "") +
      (answer.url ? '<a href="' + esc(answer.url) + '" target="_blank" rel="noopener">read the source →</a>' : "");
  }

  function resultItem(row) {
    const host = hostOf(row.url);
    const thumb = row.thumbnail
      ? '<img class="result-thumb" src="' + esc(row.thumbnail) + '" alt="" loading="lazy" onerror="this.remove()">'
      : "";
    return '<article class="result' + (row.source === "Yoph" ? " site-result" : "") + '">' +
      '<div class="result-main">' +
      '<span class="result-source">' + esc(row.source || host || "result") + "</span>" +
      '<h2><a href="' + esc(row.url) + '" target="_blank" rel="noopener">' + esc(row.title || row.url) + "</a></h2>" +
      (host ? '<div class="url">' + esc(host) + "</div>" : "") +
      (row.snippet ? '<p class="snippet">' + esc(row.snippet) + "</p>" : "") +
      "</div>" + thumb + "</article>";
  }

  function imageCard(row) {
    return '<article class="image-card"><a href="' + esc(row.url) + '" target="_blank" rel="noopener">' +
      '<img src="' + esc(row.image || row.url) + '" alt="' + esc(row.title || "image") + '" loading="lazy" onerror="this.closest(\'article\').remove()">' +
      '</a><div class="image-meta"><h3>' + esc(row.title || "Untitled") + "</h3><p>" + esc(row.snippet || row.source || "") + "</p></div></article>";
  }

  function newsRow(row) {
    return '<article class="news-row"><div class="news-meta">' + esc(row.meta || row.source || "") + "</div>" +
      '<h2><a href="' + esc(row.url) + '" target="_blank" rel="noopener">' + esc(row.title || row.url) + "</a></h2>" +
      (row.snippet ? "<p>" + esc(row.snippet) + "</p>" : "") + "</article>";
  }

  function render(data) {
    hidePanels();
    renderAnswer(data.answer);
    const rows = data.results || [];

    if (!rows.length) {
      showNote(data.note || "Nothing answered to that. Try a broader word, or another lens.");
    } else if (state.tab === "images") {
      results.innerHTML = '<div class="images">' + rows.map(imageCard).join("") + "</div>";
    } else if (state.tab === "news") {
      results.innerHTML = '<div class="news">' + rows.map(newsRow).join("") + "</div>";
    } else {
      results.innerHTML = rows.map(resultItem).join("");
    }

    if (data.note && rows.length) showNote(data.note);

    if (data.elsewhere && data.elsewhere.length) {
      results.insertAdjacentHTML("beforeend",
        '<div class="note"><strong>Look elsewhere:</strong> ' +
        data.elsewhere.map((item) => '<a href="' + esc(item.url) + '" target="_blank" rel="noopener">' + esc(item.label) + "</a>").join(" · ") +
        "</div>");
    }

    if (data.more) {
      results.insertAdjacentHTML("beforeend",
        '<div class="pager">' +
        '<button class="btn" type="button" data-page="' + (state.page - 1) + '"' + (state.page <= 1 ? " disabled" : "") + ">← previous</button>" +
        '<button class="btn" type="button" data-page="' + (state.page + 1) + '">next →</button>' +
        "</div>");
    }
  }

  async function showEmpty(mode) {
    hidePanels();
    results.innerHTML = "";
    emptyEl.hidden = false;

    let recent = localRecent();
    if (state.token) {
      try {
        const res = await fetch(API + "/api/history", { headers: { Authorization: "Bearer " + state.token } });
        const data = await res.json();
        const seen = new Set(recent.map((row) => row.query + "\u0000" + row.tab));
        for (const row of data.items || []) {
          const key = row.query + "\u0000" + row.tab;
          if (!seen.has(key)) { seen.add(key); recent.push({ query: row.query, tab: row.tab }); }
        }
        recent = recent.slice(0, 12);
      } catch (_) { /* the local list is enough */ }
    }
    if (state.q && mode !== "ask") return;

    const chips = recent.length
      ? '<div class="chips">' + recent.map((row) =>
          '<button class="chip" type="button" data-query="' + esc(row.query) + '" data-query-tab="' + esc(row.tab || "web") + '">' + esc(row.query) + "</button>").join("") + "</div>"
      : '<p class="lede">Nothing asked yet. Start with a word, a name, or a room.</p>';
    emptyEl.innerHTML =
      "<h2>" + (mode === "ask" ? "Ask needs a Yoph account." : "Nothing asked yet.") + "</h2>" +
      '<p class="lede">' + (mode === "ask"
        ? "Sign in to send the question through the Yoph assistant. The free lenses work without an account."
        : "Recent queries live on this device. Signed-in queries also live in your Yoph account, and you can clear them.") + "</p>" +
      chips +
      '<div class="lens-cards">' +
      '<article class="lens-card"><h3>Web</h3><p>Wikipedia, DuckDuckGo and Mojeek, when they answer.</p></article>' +
      '<article class="lens-card"><h3>Images</h3><p>Openverse and Wikimedia Commons, with credit.</p></article>' +
      '<article class="lens-card"><h3>News</h3><p>The GDELT wire, most recent first.</p></article>' +
      '<article class="lens-card"><h3>Wiki</h3><p>The Wikipedia index, with summaries and pictures.</p></article>' +
      '<article class="lens-card"><h3>Site</h3><p>Every room in the Yoph building, found by name.</p></article>' +
      '<article class="lens-card"><h3>Ask</h3><p>The Yoph assistant, with a Yoph account.</p></article>' +
      "</div>";
  }

  async function run(push = true) {
    writeParams(push);
    if (input) input.value = state.q;
    syncLenses();
    if (!state.q) { showEmpty(); return; }
    if (state.tab === "ask" && !state.token) { showEmpty("ask"); return; }

    setBusy(true);
    hidePanels();
    results.innerHTML = '<p class="lede">Reading the signal…</p>';
    try {
      const headers = {};
      if (state.token) headers.Authorization = "Bearer " + state.token;
      const url = API + "/api/search?q=" + encodeURIComponent(state.q) + "&tab=" + encodeURIComponent(state.tab) + "&page=" + state.page;
      const res = await fetch(url, { headers });
      const data = await res.json().catch(() => null);
      if (!data) throw new Error("The search sent something unreadable.");
      if (data.error) throw new Error(data.error);
      render(data);
      remember(state.q, state.tab);
    } catch (err) {
      results.innerHTML = "";
      showNote(err.message || "The search could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------------------------------------------ wiring */

  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      state.q = (input.value || "").trim();
      state.page = 1;
      run(true);
    });
  }

  if (lenses) {
    lenses.addEventListener("click", (event) => {
      const button = event.target.closest("[data-tab]");
      if (!button) return;
      state.tab = button.dataset.tab;
      state.page = 1;
      run(true);
    });
  }

  results.addEventListener("click", (event) => {
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      const next = parseInt(pageButton.dataset.page, 10);
      if (next >= 1) { state.page = next; run(true); window.scrollTo({ top: 0, behavior: "smooth" }); }
    }
  });

  emptyEl.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-query]");
    if (!chip) return;
    state.q = chip.dataset.query;
    state.tab = chip.dataset.queryTab || "web";
    state.page = 1;
    run(true);
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-account-open]")) { event.preventDefault(); openAccount(); return; }
    if (event.target.closest("[data-signout]")) { event.preventDefault(); signOut(); return; }
    if (event.target.closest("[data-history-clear]")) { event.preventDefault(); clearHistory(); }
  });

  if (dialog) {
    dialog.addEventListener("submit", (event) => {
      const authForm = event.target.closest("[data-auth-form]");
      if (!authForm) return; // the close form keeps its default behaviour
      event.preventDefault();
      submitAuth(authForm);
    });
  }

  window.addEventListener("popstate", () => {
    readParams();
    if (input) input.value = state.q;
    syncLenses();
    if (state.q) run(false); else showEmpty();
  });

  /* reading bar + reveal */
  function progress() {
    const bar = $("[data-progress]");
    if (!bar) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const update = () => { bar.style.width = max > 0 ? Math.min(100, (window.scrollY / max) * 100) + "%" : "0"; };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
  }

  $$("[data-year]").forEach((el) => { el.textContent = new Date().getFullYear(); });

  readParams();
  if (input) input.value = state.q;
  syncLenses();
  syncAccountUI();
  progress();
  restore().then(() => { if (state.q) run(false); else showEmpty(); });
})();
