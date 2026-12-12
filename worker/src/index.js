/* Yoph Search — the Worker.
 *
 * One backend for the static page. It does three things:
 *   1. aggregates free sources: Marginalia for the general web, then Hacker
 *      News, GitHub, arXiv, Open Library, iTunes and Wikipedia, plus
 *      Openverse/Commons for images, GDELT/Google News for news and the
 *      DuckDuckGo Instant Answer when it has one,
 *   2. checks a Yoph account token against the existing Yoph Cloud Worker,
 *   3. keeps a small search history for signed-in people in D1.
 *
 * No provider here needs a key. If one is blocked from Cloudflare's addresses,
 * the reply says so and the page offers the same query to another engine.
 */

const UA = "Mozilla/5.0 (compatible; YophSearch/1.0; +https://yoph-kill.github.io/yoph-search/)";
const TABS = ["web", "images", "news", "wiki", "site", "ask"];
const TTL = { web: 3600, images: 21600, news: 300, wiki: 86400, site: 21600, ask: 0 };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function bearer(req) {
  const header = req.headers.get("authorization") || "";
  return header.replace(/^Bearer\s+/i, "").trim();
}

async function get(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 12000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function safe(promise) {
  try { return await promise; } catch (_) { return null; }
}

/* Account calls go to the existing Yoph Cloud Worker. A service binding is
   used when it exists, because Cloudflare blocks a Worker from fetching
   another Worker on the same workers.dev zone. */
function authFetch(env, options) {
  if (env.YOPH) return env.YOPH.fetch("https://yoph/", options);
  return get(env.AUTH_ENDPOINT, options);
}

function strip(html) {
  return String(html == null ? "" : html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/\s+/g, " ").trim();
}

function clip(value, max) {
  const text = String(value == null ? "" : value);
  return text.length > max ? text.slice(0, max).trim() + "…" : text;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_) { return ""; }
}

/* --------------------------------------------------------------- providers */

function unwrapDuck(href) {
  const clean = String(href || "").replace(/&amp;/g, "&");
  const at = clean.indexOf("uddg=");
  if (at > -1) {
    try { return decodeURIComponent(clean.slice(at + 5).split("&")[0]); } catch (_) { return ""; }
  }
  return /^https?:\/\//i.test(clean) ? clean : "";
}

async function duckduckgo(query) {
  const res = await get("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
    headers: { "User-Agent": UA, Accept: "text/html" }, timeout: 7000,
  });
  if (!res.ok) throw httpError(502, "DuckDuckGo answered " + res.status + ".");
  const html = (await res.text()).slice(0, 500000);
  if (/anomaly|unusual traffic|captcha|challenge/i.test(html)) throw httpError(502, "DuckDuckGo asked to be left alone.");
  const snippets = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => strip(m[1]));
  const rows = [];
  const seen = new Set();
  [...html.matchAll(/<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].forEach((m, index) => {
    const url = unwrapDuck(m[1]);
    if (!url || seen.has(url)) return;
    seen.add(url);
    rows.push({ title: strip(m[2]) || url, url, snippet: snippets[index] || "", source: "DuckDuckGo" });
  });
  return rows.slice(0, 10);
}

async function mojeek(query) {
  const res = await get("https://www.mojeek.com/search?q=" + encodeURIComponent(query), {
    headers: { "User-Agent": UA, Accept: "text/html" }, timeout: 7000,
  });
  if (!res.ok) throw httpError(502, "Mojeek answered " + res.status + ".");
  const html = (await res.text()).slice(0, 500000);
  const snippets = [...html.matchAll(/<p class="s">([\s\S]*?)<\/p>/gi)].map((m) => strip(m[1]));
  const rows = [];
  const seen = new Set();
  [...html.matchAll(/<a[^>]+class="ob"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].forEach((m, index) => {
    const url = String(m[1] || "");
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    rows.push({ title: strip(m[2]) || url, url, snippet: snippets[index] || "", source: "Mojeek" });
  });
  return rows.slice(0, 10);
}

async function wikipedia(query, limit = 10, page = 1) {
  const offset = (page - 1) * limit;
  const url = "https://en.wikipedia.org/w/api.php?action=query&generator=search"
    + "&gsrsearch=" + encodeURIComponent(query)
    + "&gsrlimit=" + limit + "&gsroffset=" + offset
    + "&prop=extracts|pageimages&exintro=1&explaintext=1"
    + "&piprop=thumbnail&pithumbsize=240&format=json&origin=*";
  const res = await get(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw httpError(502, "Wikipedia answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  const pages = Object.values((data && data.query && data.query.pages) || {})
    .sort((a, b) => (a.index || 0) - (b.index || 0));
  const results = pages.map((page) => ({
    title: String(page.title || ""),
    url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(page.title || "").replace(/ /g, "_")),
    snippet: clip(page.extract || "", 280),
    thumbnail: page.thumbnail && page.thumbnail.source ? page.thumbnail.source : "",
    source: "Wikipedia",
  }));
  const first = pages[0];
  const answer = first && first.extract
    ? { title: String(first.title || query), text: clip(first.extract, 700), url: results[0] ? results[0].url : "", source: "Wikipedia" }
    : null;
  return { results, answer, more: Boolean(data && data.continue) };
}

async function instant(query) {
  const res = await get("https://api.duckduckgo.com/?q=" + encodeURIComponent(query)
    + "&format=json&no_html=1&skip_disambig=1", { headers: { "User-Agent": UA }, timeout: 7000 });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !data.AbstractText) return null;
  return {
    title: String(data.Heading || query),
    text: clip(data.AbstractText, 700),
    url: String(data.AbstractURL || ""),
    source: String(data.AbstractSource || "DuckDuckGo"),
  };
}

/* Marginalia's old front end is plain HTML, needs no key and has no browser
   check. It is the closest thing to a general web index that answers from
   Cloudflare, so it leads the Web lens. */
async function marginalia(query, page = 1) {
  const url = "https://old-search.marginalia.nu/search?query=" + encodeURIComponent(query)
    + "&profile=corpo" + (page > 1 ? "&page=" + page : "");
  const options = { headers: { "User-Agent": UA, Accept: "text/html" }, timeout: 7000 };
  let res = await get(url, options);
  if (!res.ok) throw httpError(502, "Marginalia answered " + res.status + ".");
  let html = (await res.text()).slice(0, 900000);
  /* The old front end occasionally returns a 1 KB error page under load.
     One short retry usually gets the result page instead. */
  if (!html.includes("card search-result")) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    res = await get(url, options);
    if (!res.ok) throw httpError(502, "Marginalia answered " + res.status + ".");
    html = (await res.text()).slice(0, 900000);
  }
  const rows = [];
  const seen = new Set();
  for (const block of html.split(/<section[^>]*class="card search-result"/i).slice(1)) {
    const href = (block.match(/<a[^>]*class="title"[^>]*href="([^"]+)"/i) || [])[1];
    const title = strip((block.match(/<a[^>]*class="title"[^>]*>([\s\S]*?)<\/a>/i) || [])[1] || "");
    const snippet = strip((block.match(/<p class="description">([\s\S]*?)<\/p>/i) || [])[1] || "");
    if (!href || !title) continue;
    const clean = strip(href);
    if (!/^https?:\/\//i.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    rows.push({
      title,
      url: clean,
      snippet: clip(snippet, 280),
      meta: hostOf(clean),
      source: "Marginalia",
    });
  }
  return rows.slice(0, 25);
}

async function hackerNews(query) {
  const url = "https://hn.algolia.com/api/v1/search?query=" + encodeURIComponent(query)
    + "&tags=story&hitsPerPage=8";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 8000 });
  if (!res.ok) throw httpError(502, "Hacker News answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  return ((data && data.hits) || []).map((hit) => {
    const target = hit.url || ("https://news.ycombinator.com/item?id=" + hit.objectID);
    return {
      title: String(hit.title || hit.story_title || "Hacker News story"),
      url: target,
      snippet: clip(strip(hit.story_text || ""), 220),
      meta: hostOf(target) || "news.ycombinator.com",
      source: "Hacker News",
    };
  }).filter((row) => row.url);
}

async function githubRepos(query) {
  const url = "https://api.github.com/search/repositories?q=" + encodeURIComponent(query)
    + "&per_page=6&sort=stars&order=desc";
  const res = await get(url, {
    headers: { "User-Agent": UA, Accept: "application/vnd.github+json" }, timeout: 8000,
  });
  if (!res.ok) throw httpError(502, "GitHub answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  return ((data && data.items) || []).map((repo) => ({
    title: String(repo.full_name || ""),
    url: String(repo.html_url || ""),
    snippet: clip(repo.description || "", 240),
    meta: "★ " + (repo.stargazers_count || 0) + (repo.language ? " · " + repo.language : ""),
    source: "GitHub",
  })).filter((row) => row.url);
}

async function arxiv(query) {
  const url = "https://export.arxiv.org/api/query?search_query=all:" + encodeURIComponent(query)
    + "&start=0&max_results=6&sortBy=relevance";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 10000 });
  if (!res.ok) throw httpError(502, "arXiv answered " + res.status + ".");
  const xml = (await res.text()).slice(0, 700000);
  const rows = [];
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
    const entry = match[1];
    const title = strip(tag(entry, "title"));
    const id = tag(entry, "id");
    if (!title || !id) continue;
    rows.push({
      title,
      url: id,
      snippet: clip(strip(tag(entry, "summary")), 260),
      meta: tag(entry, "published").slice(0, 10),
      source: "arXiv",
    });
  }
  return rows;
}

async function openLibrary(query) {
  const url = "https://openlibrary.org/search.json?q=" + encodeURIComponent(query)
    + "&limit=6&fields=key,title,author_name,first_publish_year";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 8000 });
  if (!res.ok) throw httpError(502, "Open Library answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  return ((data && data.docs) || []).map((doc) => ({
    title: String(doc.title || ""),
    url: "https://openlibrary.org" + String(doc.key || ""),
    snippet: (doc.author_name || []).slice(0, 2).join(", "),
    meta: doc.first_publish_year ? String(doc.first_publish_year) : "Open Library",
    source: "Open Library",
  })).filter((row) => row.title && row.url !== "https://openlibrary.org");
}

async function itunes(query) {
  const url = "https://itunes.apple.com/search?term=" + encodeURIComponent(query) + "&limit=6&media=all";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 8000 });
  if (!res.ok) throw httpError(502, "iTunes answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  return ((data && data.results) || []).map((item) => ({
    title: String(item.trackName || item.collectionName || ""),
    url: String(item.trackViewUrl || item.collectionViewUrl || ""),
    snippet: clip(item.description || "", 220),
    meta: String(item.artistName || item.primaryGenreName || ""),
    source: "iTunes",
  })).filter((row) => row.title && row.url);
}

async function openverse(query, page) {
  const url = "https://api.openverse.org/v1/images/?q=" + encodeURIComponent(query)
    + "&page=" + page + "&page_size=20";
  const res = await get(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw httpError(502, "Openverse answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  const rows = (data && data.results) || [];
  return rows.map((row) => ({
    title: String(row.title || "Untitled"),
    url: String(row.foreign_landing_url || row.url || ""),
    image: String(row.thumbnail || row.url || ""),
    snippet: [row.creator, row.license].filter(Boolean).join(" · "),
    source: "Openverse",
  }));
}

async function commons(query) {
  const url = "https://commons.wikimedia.org/w/api.php?action=query&generator=search"
    + "&gsrsearch=" + encodeURIComponent(query) + "&gsrnamespace=6&gsrlimit=12"
    + "&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=400&format=json&origin=*";
  const res = await get(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw httpError(502, "Wikimedia Commons answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  const pages = Object.values((data && data.query && data.query.pages) || {});
  return pages.map((page) => {
    const info = (page.imageinfo || [])[0] || {};
    const meta = info.extmetadata || {};
    return {
      title: String(page.title || "").replace(/^File:/, ""),
      url: String(info.descriptionurl || ""),
      image: String(info.thumburl || info.url || ""),
      snippet: [strip(meta.Artist && meta.Artist.value), strip(meta.LicenseShortName && meta.LicenseShortName.value)].filter(Boolean).join(" · "),
      source: "Wikimedia Commons",
    };
  }).filter((row) => row.image);
}

async function gdelt(query) {
  const url = "https://api.gdeltproject.org/api/v2/doc/doc?query=" + encodeURIComponent(query)
    + "&mode=artlist&maxrecords=25&format=json&sort=datedesc";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 15000 });
  if (res.status === 429) return { results: [], note: "The news wire is resting. Try again in a few seconds." };
  if (!res.ok) throw httpError(502, "The news wire answered " + res.status + ".");
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { return { results: [], note: "The news wire sent something unreadable." }; }
  const rows = ((data && data.articles) || []).map((article) => ({
    title: String(article.title || ""),
    url: String(article.url || ""),
    snippet: String(article.domain || ""),
    meta: formatSeen(article.seendate),
    source: "GDELT",
  }));
  return {
    results: rows,
    more: false,
    elsewhere: [{ label: "Google News", url: "https://news.google.com/search?q=" + encodeURIComponent(query) }],
  };
}

function formatSeen(value) {
  const text = String(value || "");
  const match = text.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  return match ? match[1] + "-" + match[2] + "-" + match[3] + " " + match[4] + ":" + match[5] : text;
}

function tag(xml, name) {
  const match = xml.match(new RegExp("<" + name + "[^>]*>([\\s\\S]*?)<\\/" + name + ">", "i"));
  if (!match) return "";
  return strip(match[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, ""));
}

function formatRssDate(value) {
  const at = Date.parse(String(value || ""));
  if (!at) return "";
  return new Date(at).toISOString().slice(0, 16).replace("T", " ");
}

/* Google News RSS is the fallback when GDELT asks us to wait. It needs no key
   and it is the same wire most readers already know. */
async function googleNews(query) {
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(query)
    + "&hl=en-US&gl=US&ceid=US:en";
  const res = await get(url, { headers: { "User-Agent": UA }, timeout: 15000 });
  if (!res.ok) throw httpError(502, "Google News answered " + res.status + ".");
  const xml = (await res.text()).slice(0, 700000);
  const rows = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    const title = tag(item, "title");
    const link = tag(item, "link");
    if (!title || !link) continue;
    rows.push({
      title,
      url: link,
      snippet: tag(item, "source"),
      meta: formatRssDate(tag(item, "pubDate")),
      source: "Google News",
    });
    if (rows.length >= 25) break;
  }
  return rows;
}

async function newsLens(query) {
  /* Google News keeps the query tight; GDELT is the fallback because its
     full-text wire is broader and noisier. */
  const google = await safe(googleNews(query));
  if (google && google.length) {
    return { results: google, more: false, elsewhere: [{ label: "GDELT", url: "https://www.gdeltproject.org/" }] };
  }
  const wire = await safe(gdelt(query));
  if (wire && wire.results && wire.results.length) return wire;
  return wire || { results: [], note: "The news wire did not answer. Try again in a moment." };
}

/* ------------------------------------------------------------- site index */

let siteCache = null;
let siteAt = 0;

async function siteIndex(env) {
  if (siteCache && Date.now() - siteAt < 6 * 3600 * 1000) return siteCache;
  const res = await get(env.SITE_INDEX, { headers: { "User-Agent": UA }, timeout: 15000 });
  if (!res.ok) throw httpError(502, "The Yoph index answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data)) throw httpError(502, "The Yoph index sent something unreadable.");
  siteCache = data;
  siteAt = Date.now();
  return data;
}

function scoreSite(item, query) {
  const hay = [item.title, item.short, item.kicker, item.wing, (item.tags || []).join(" "), item.text]
    .join(" ").toLowerCase();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  let total = 0;
  for (const term of terms) {
    const at = hay.indexOf(term);
    if (at === -1) return 0;
    total += 10 + (String(item.title || "").toLowerCase().includes(term) ? 20 : 0) - Math.min(9, at / 200);
  }
  return total;
}

async function siteSearch(query, env) {
  const index = await siteIndex(env);
  const rows = index
    .map((item) => ({ item, score: scoreSite(item, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(({ item }) => ({
      title: String(item.title || ""),
      url: new URL(item.href || "", env.SITE_BASE).toString(),
      snippet: [item.short, item.kicker].filter(Boolean).join(" — "),
      meta: String(item.wing || ""),
      source: "Yoph",
    }));
  return { results: rows, more: false };
}

/* ------------------------------------------------------------------ lenses */

function elsewhere(query) {
  const q = encodeURIComponent(query);
  return [
    { label: "Google", url: "https://www.google.com/search?q=" + q },
    { label: "Bing", url: "https://www.bing.com/search?q=" + q },
    { label: "DuckDuckGo", url: "https://duckduckgo.com/?q=" + q },
    { label: "Brave", url: "https://search.brave.com/search?q=" + q },
    { label: "Mojeek", url: "https://www.mojeek.com/search?q=" + q },
    { label: "Marginalia", url: "https://search.marginalia.nu/search?query=" + q },
  ];
}

async function webLens(query, page) {
  const [marg, hn, gh, arx, books, tunes, wiki, ddgAnswer] = await Promise.all([
    safe(marginalia(query, page)),
    safe(hackerNews(query)),
    safe(githubRepos(query)),
    safe(arxiv(query)),
    safe(openLibrary(query)),
    safe(itunes(query)),
    safe(wikipedia(query, 6, page)),
    safe(instant(query)),
  ]);
  const rows = [];
  const seen = new Set();
  /* Cap each source, then take one from each in turn. Two Marginalia results
     open the page, and the rest of the mix is visible without scrolling. */
  const buckets = [
    [(marg || []).slice(0, 12), "Marginalia"],
    [(hn || []).slice(0, 3), "Hacker News"],
    [(gh || []).slice(0, 3), "GitHub"],
    [(arx || []).slice(0, 2), "arXiv"],
    [(books || []).slice(0, 2), "Open Library"],
    [(tunes || []).slice(0, 2), "iTunes"],
    [((wiki && wiki.results) || []).slice(0, 3), "Wikipedia"],
  ];
  const take = ([list, source]) => {
    while (list.length) {
      const row = list.shift();
      if (!row || !row.url || seen.has(row.url)) continue;
      seen.add(row.url);
      rows.push({ ...row, source: row.source || source });
      return true;
    }
    return false;
  };
  take(buckets[0]);
  take(buckets[0]);
  let moved = true;
  while (moved) {
    moved = false;
    for (const bucket of buckets) {
      if (take(bucket)) moved = true;
    }
  }
  const body = {
    results: rows.slice(0, 24),
    more: Boolean((marg && marg.length >= 20) || (wiki && wiki.more)),
  };
  const answer = ddgAnswer || (wiki && wiki.answer) || null;
  if (answer) body.answer = answer;
  if (!rows.length) {
    body.note = "The open sources did not answer this time. Try another lens or one of the engines below.";
    body.elsewhere = elsewhere(query);
  }
  return body;
}

async function imageLens(query, page) {
  const [open, common, wiki] = await Promise.all([
    safe(openverse(query, page)),
    safe(commons(query)),
    safe(wikipedia(query, 6, page)),
  ]);
  const rows = [];
  const seen = new Set();
  for (const row of [...(open || []), ...(common || [])]) {
    if (!row.image || seen.has(row.image)) continue;
    seen.add(row.image);
    rows.push(row);
  }
  for (const row of (wiki && wiki.results) || []) {
    if (!row.thumbnail || seen.has(row.thumbnail)) continue;
    seen.add(row.thumbnail);
    rows.push({ title: row.title, url: row.url, image: row.thumbnail, snippet: "Wikipedia", source: "Wikipedia" });
  }
  return { results: rows.slice(0, 36), more: Boolean(open && open.length >= 20) };
}

async function wikiLens(query, page) {
  const data = await wikipedia(query, 10, page);
  return { results: data.results, answer: data.answer, more: data.more };
}

async function askLens(query, token, env) {
  if (!token) throw httpError(401, "Sign in to use Ask.");
  const res = await authFetch(env, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8", Authorization: "Bearer " + token },
    body: JSON.stringify({ action: "web.search", query }),
    timeout: 25000,
  });
  const data = await res.json().catch(() => null);
  if (!data) throw httpError(502, "The assistant sent something unreadable.");
  if (data.error) throw httpError(data.error.code || 502, data.error.message || "The assistant refused.");
  return {
    answer: { title: query, text: data.answer || "", source: "Yoph assistant · " + (data.via || "web") },
    results: (data.sources || []).map((source) => ({
      title: source.title, url: source.url, snippet: "", source: "Yoph web",
    })),
    more: false,
  };
}

/* ------------------------------------------------------------------ budget */

async function underBudget(env) {
  const day = new Date().toISOString().slice(0, 10);
  const cap = Number(env.DAILY_UPSTREAM || 3000);
  const row = await env.DB.prepare(
    "INSERT INTO budget(day, used) VALUES(?1, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1 RETURNING used"
  ).bind(day).first();
  return (row && row.used ? row.used : 1) <= cap;
}

/* ---------------------------------------------------------------- accounts */

async function session(token, env) {
  if (!token) return null;
  const res = await authFetch(env, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8", Authorization: "Bearer " + token },
    body: JSON.stringify({ action: "auth.session" }),
    timeout: 10000,
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && data.user ? data : null;
}

async function history(req, env) {
  const token = bearer(req);
  const who = await session(token, env);
  if (!who) return json({ error: "Sign in first." }, 401);
  const userId = who.user.id;

  if (req.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT query, tab, at FROM history WHERE user_id = ? ORDER BY at DESC LIMIT 30"
    ).bind(userId).all();
    return json({ items: results || [] });
  }
  if (req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    const query = String(body.query || "").trim().slice(0, 200);
    if (!query) return json({ error: "Missing query." }, 400);
    const tab = TABS.includes(body.tab) ? body.tab : "web";
    await env.DB.prepare(
      "INSERT INTO history(id, user_id, query, tab) VALUES(?1, ?2, ?3, ?4)"
    ).bind(crypto.randomUUID(), userId, query, tab).run();
    await env.DB.prepare(
      "DELETE FROM history WHERE user_id = ?1 AND id NOT IN (SELECT id FROM history WHERE user_id = ?1 ORDER BY at DESC LIMIT 50)"
    ).bind(userId).run();
    return json({ ok: true });
  }
  if (req.method === "DELETE") {
    await env.DB.prepare("DELETE FROM history WHERE user_id = ?").bind(userId).run();
    return json({ ok: true });
  }
  return json({ error: "Method not allowed." }, 405);
}

/* ------------------------------------------------------------------ search */

async function search(req, env, ctx, url) {
  const query = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const tabParam = url.searchParams.get("tab") || "web";
  const tab = TABS.includes(tabParam) ? tabParam : "web";
  const page = Math.max(1, Math.min(10, parseInt(url.searchParams.get("page") || "1", 10) || 1));
  if (!query) return json({ query: "", tab, page, results: [] });

  const cacheable = tab !== "ask";
  const cacheKey = cacheable
    ? new Request("https://yoph-search-cache.internal/" + tab + "/" + page + "/" + encodeURIComponent(query.toLowerCase()), { method: "GET" })
    : null;
  if (cacheKey) {
    const hit = await caches.default.match(cacheKey);
    if (hit) {
      const body = await hit.json().catch(() => null);
      if (body) return json({ ...body, cached: true });
    }
  }

  if (tab !== "site" && tab !== "ask" && !(await underBudget(env))) {
    return json({ error: "The search has done as much as it can today. Try again tomorrow." }, 429);
  }

  let body;
  if (tab === "images") body = await imageLens(query, page);
  else if (tab === "news") body = await newsLens(query);
  else if (tab === "wiki") body = await wikiLens(query, page);
  else if (tab === "site") body = await siteSearch(query, env);
  else if (tab === "ask") body = await askLens(query, bearer(req), env);
  else body = await webLens(query, page);

  const payload = { query, tab, page, ...body };
  if (cacheKey) {
    const ttl = TTL[tab] || 3600;
    const stored = new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=" + ttl },
    });
    ctx.waitUntil(caches.default.put(cacheKey, stored));
  }
  return json(payload);
}

/* -------------------------------------------------------------------- main */

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);

    try {
      if (url.pathname === "/api/health") {
        return json({ ok: true, service: "yoph-search", time: new Date().toISOString() });
      }
      if (url.pathname === "/api/search") return await search(req, env, ctx, url);
      if (url.pathname === "/api/me") {
        const who = await session(bearer(req), env);
        return who ? json({ user: who.user, admin: Boolean(who.admin) }) : json({ error: "Sign in first." }, 401);
      }
      if (url.pathname === "/api/history") return await history(req, env);
      return json({ error: "Not found." }, 404);
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      if (status >= 500) console.error("yoph-search:", err && err.stack ? err.stack : err);
      return json({ error: (err && err.message) || "Server error." }, status);
    }
  },
};
