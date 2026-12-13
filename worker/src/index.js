/* Yoph Search — the Worker.
 *
 * One backend for the static page. It does three things:
 *   1. asks Brave Search for the web results (rendered through Jina Reader,
 *      because Brave answers datacenter addresses with a captcha), falls back
 *      to Dogpile and Bing, and keeps Openverse/Commons for images,
 *      the Wikipedia summary when it has one,
 *   2. checks a Yoph account token against the existing Yoph Cloud Worker,
 *   3. keeps a small search history for signed-in people in D1.
 *
 * No provider here needs a key. If Brave or the proxy is blocked, the web lens
 * tries Dogpile and then Bing; if all three are blocked, the reply says so and
 * the page shows the reason.
 */

const UA = "Mozilla/5.0 (compatible; YophSearch/1.0; +https://yoph-kill.github.io/yoph-search/)";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const TABS = ["web", "images", "wiki", "site", "ask", "news"];
const TTL = { web: 3600, images: 21600, wiki: 86400, site: 21600, ask: 0, news: 900 };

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

function xmlText(value) {
  return strip(String(value == null ? "" : value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_) { return ""; }
}

const TRACKING_PARAMS = new Set([
  "msockid", "gclid", "fbclid", "mc_cid", "mc_eid", "cmpid", "oc",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
  "at_medium", "at_campaign", "ref_src", "ref_url",
]);

const MS_HOST = /(^|\.)(?:microsoft\.com|microsoft365\.com|msn\.com|bing\.com|office\.com|office\.net|live\.com|outlook\.com|windows\.com|windowsupdate\.com|microsoftonline\.com|sharepoint\.com|xbox\.com|azure\.com)$/i;

const MS_QUERY = /\b(?:microsoft|windows(?:\s+(?:10|11|8|7|xp|vista|server|update|os|laptop|pc|computer|download|activation|key|iso|install|installer|defender|terminal|powershell|explorer|search|store|media|player|movie|photos|calendar|mail|copilot|365))?|msn|bing|outlook|excel|onedrive|sharepoint|xbox|azure|powerpoint|microsoft\s*365|office\s*365|microsoft\s*office|ms\s*office|office\s+(?:suite|app|software|install|download|update|login|365)|microsoft\s*word|ms\s*word|microsoft\s*teams|visual\s*studio|surface\s*(?:pro|laptop|book|go|hub)|copilot|internet\s*explorer|microsoft\s*edge)\b/i;

/* Search engines decorate outbound links with tracking parameters, and Bing
   News wraps every story in its own redirect. Strip both so a result points
   at the publisher instead of at a Microsoft host. */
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
  } catch (_) {
    return raw;
  }
}

/* Microsoft's engines rank Microsoft's own pages high for nearly every query.
   Keep those pages where they belong: when the query is not about Microsoft,
   demote them and drop them once enough independent results exist. */
function rankResults(rows, query, options = {}) {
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
  const allowance = options.keepMicrosoft == null ? 2 : options.keepMicrosoft;
  const ranked = keep.length >= 5 ? keep : keep.concat(microsoft.slice(0, allowance));
  if (ranked.length) return ranked;
  return options.allowMicrosoftFallback === false ? [] : cleaned;
}

/* --------------------------------------------------------------- providers */

async function wikipedia(query, limit = 10, page = 1) {
  const offset = (page - 1) * limit;
  const url = "https://en.wikipedia.org/w/api.php?action=query&generator=search"
    + "&gsrsearch=" + encodeURIComponent(query)
    + "&gsrlimit=" + limit + "&gsroffset=" + offset
    + "&prop=extracts|pageimages&exintro=1&explaintext=1"
    + "&piprop=thumbnail&pithumbsize=480&format=json&origin=*";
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
    ? {
      title: String(first.title || query),
      text: clip(first.extract, 700),
      url: results[0] ? results[0].url : "",
      image: results[0] ? results[0].thumbnail : "",
      source: "Wikipedia",
    }
    : null;
  return { results, answer, more: Boolean(data && data.continue) };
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

async function braveLens(query, page = 1) {
  const offset = page > 1 ? "&offset=" + (page - 1) : "";
  const target = "https://search.brave.com/search?q=" + encodeURIComponent(query) + offset;
  const res = await get("https://r.jina.ai/" + target, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html",
      "X-Return-Format": "html",
    },
    timeout: 25000,
  });
  if (!res.ok) throw httpError(502, "Brave answered " + res.status + ".");
  const html = (await res.text()).slice(0, 1200000);
  if (!/data-type="web"/i.test(html)) {
    throw httpError(502, /captcha|needs JavaScript|suspicious/i.test(html)
      ? "Brave asked for a captcha."
      : "Brave did not return web results.");
  }
  const rows = [];
  const seen = new Set();
  const blocks = /<div class="snippet[^"]*" data-pos="\d+" data-type="web"[^>]*>([\s\S]*?)(?=<div class="snippet[^"]*" data-pos="|<\/main>|$)/gi;
  let match;
  while ((match = blocks.exec(html)) && rows.length < 24) {
    const body = match[1];
    const titleMatch = body.match(/<div class="title search-snippet-title[^"]*" title="([^"]*)">/i);
    const urlMatch = body.match(/<cite class="snippet-url[^"]*">([\s\S]*?)<\/cite>/i);
    const siteMatch = body.match(/<div class="desktop-small-semibold t-secondary text-ellipsis">([\s\S]*?)<\/div>/i);
    const snippetMatch = body.match(/<div class="generic-snippet[^"]*">[\s\S]*?<div class="content[^"]*">([\s\S]*?)<\/div>/i);
    const url = urlMatch
      ? strip(urlMatch[1]).replace(/\s*›\s*/g, "/").replace(/\s+/g, "")
      : "";
    if (!/^https?:\/\//i.test(url) || url.includes("…") || seen.has(url)) continue;
    seen.add(url);
    let snippet = snippetMatch ? strip(snippetMatch[1]) : "";
    snippet = snippet.replace(/^(?:\d+\s+(?:minute|hour|day|week|month|year)s?\s+ago|\w+\s+\d{1,2},\s+\d{4})\s*[-–]\s*/i, "");
    const title = titleMatch ? strip(titleMatch[1]) : "";
    rows.push({
      title: title || hostOf(url) || url,
      url,
      snippet: clip(snippet, 320),
      source: siteMatch ? strip(siteMatch[1]) : "Brave",
    });
  }
  if (!rows.length) throw httpError(502, "Brave returned no usable web results.");
  return { results: rows, more: rows.length >= 10 };
}

/* Dogpile answers the same query as JSON from its own search endpoint. The
   list sits under `results` today; the other keys and the shallow scan keep the
   lens working if Dogpile renames it. */
function dogpileRows(data, depth = 0) {
  if (!data || typeof data !== "object" || depth > 3) return [];
  if (Array.isArray(data)) {
    return data.some((item) => item && (item.clickUrl || item.url)) ? data : [];
  }
  for (const key of ["results", "web", "organic", "items"]) {
    const found = dogpileRows(data[key], depth + 1);
    if (found.length) return found;
  }
  for (const value of Object.values(data)) {
    const found = dogpileRows(value, depth + 1);
    if (found.length) return found;
  }
  return [];
}

async function dogpileLens(query, page = 1) {
  const res = await get("https://www.dogpile.com/api/search", {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://www.dogpile.com",
      Referer: "https://www.dogpile.com/",
    },
    body: JSON.stringify({ q: query, page, qadf: "moderate" }),
    timeout: 20000,
  });
  if (!res.ok) throw httpError(502, "Dogpile answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  const rows = [];
  const seen = new Set();
  for (const item of dogpileRows(data)) {
    const url = String(item.clickUrl || item.url || "");
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    rows.push({
      title: strip(item.title) || hostOf(url) || url,
      url,
      snippet: clip(strip(item.description), 320),
      source: hostOf(url),
    });
    if (rows.length >= 24) break;
  }
  if (!rows.length) throw httpError(502, "Dogpile returned no usable web results.");
  return { results: rows, more: rows.length >= 10 };
}

/* Bing serves plain HTML results, so it needs no reader proxy. Its own links
   are redirects with the target base64url-encoded in `u=a1...`. */
function bingTarget(href) {
  const link = String(href || "").replace(/&amp;/g, "&");
  if (!/^https?:\/\//i.test(link)) return "";
  if (!/bing\.com\/ck\/a/i.test(link)) return link;
  const match = link.match(/[?&]u=a1([^&]+)/);
  if (!match) return "";
  const b64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
  try {
    return atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  } catch (_) {
    return "";
  }
}

async function bingLens(query, page = 1) {
  const target = "https://www.bing.com/search?q=" + encodeURIComponent(query) +
    "&first=" + ((page - 1) * 10 + 1) + "&count=10";
  const res = await get(target, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
    },
    timeout: 20000,
  });
  if (!res.ok) throw httpError(502, "Bing answered " + res.status + ".");
  const html = (await res.text()).slice(0, 1200000);
  const rows = [];
  const seen = new Set();
  for (const block of html.split('<li class="b_algo"').slice(1)) {
    if (rows.length >= 24) break;
    const head = block.match(/<h2[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!head) continue;
    const url = bingTarget(head[1]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const caption = block.match(/<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = strip(caption ? caption[1] : "").replace(/(?:\s*(?:Read more|…))+\s*$/i, "");
    rows.push({
      title: strip(head[2]) || hostOf(url) || url,
      url,
      snippet: clip(snippet, 320),
      source: hostOf(url),
    });
  }
  if (!rows.length) throw httpError(502, "Bing returned no usable web results.");
  /* Bing answers `first=11` with the first page again for non-browser clients,
     so this lens only ever has one page of results. */
  return { results: rows, more: false };
}

/* News arrives as RSS. Google News covers a query and Bing is the fallback;
   the BBC feed answers a bare "news" when both are blocked. */
function rssRows(xml, limit = 12) {
  const rows = [];
  const seen = new Set();
  for (const block of String(xml || "").match(/<item[\s\S]*?<\/item>/gi) || []) {
    if (rows.length >= limit) break;
    const title = xmlText((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    const link = cleanUrl(xmlText((block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || ""));
    if (!title || !/^https?:\/\//i.test(link) || seen.has(link)) continue;
    seen.add(link);
    const source = xmlText((block.match(/<(?:News:)?source[^>]*>([\s\S]*?)<\/(?:News:)?source>/i) || [])[1] || "");
    const description = xmlText((block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] || "");
    const published = xmlText((block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] || "");
    rows.push({
      title,
      url: link,
      snippet: clip(description.replace(title, "").trim(), 180),
      source: source || hostOf(link),
      published,
      image: "",
    });
  }
  return rows;
}

async function rss(url, timeout = 15000) {
  const res = await get(url, { headers: { "User-Agent": BROWSER_UA, Accept: "application/rss+xml, application/xml, text/xml" }, timeout });
  if (!res.ok) throw httpError(502, "The news feed answered " + res.status + ".");
  return rssRows(await res.text());
}

async function newsLens(query) {
  const failures = [];
  const feeds = query
    ? [
      "https://news.google.com/rss/search?q=" + encodeURIComponent(query) + "&hl=en-US&gl=US&ceid=US:en",
      "https://www.bing.com/news/search?q=" + encodeURIComponent(query) + "&format=RSS",
    ]
    : [
      "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en",
      "https://feeds.bbci.co.uk/news/rss.xml",
    ];
  /* Bing News wraps stories in bing.com redirects and many of them resolve to
     msn.com. Keep only links that reach an independent publisher. */
  const usable = (rows) => {
    const results = rankResults(rows, query, { keepMicrosoft: 0, allowMicrosoftFallback: false });
    return results.length ? { results, more: false } : null;
  };
  for (const feed of feeds) {
    try {
      const found = usable(await rss(feed));
      if (found) return found;
      failures.push("The news feed had no publisher stories.");
    } catch (err) {
      failures.push(String((err && err.message) || "The news feed did not answer."));
    }
  }
  /* A query feed can be rate-limited while the top stories still answer.
     Prefer a matching headline, then fall back to the top stories with a
     flag so the page can say what it is showing. */
  if (query) {
    const terms = query.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    for (const feed of ["https://feeds.bbci.co.uk/news/rss.xml", "https://www.theguardian.com/world/rss"]) {
      try {
        const rows = await rss(feed);
        if (!rows.length) continue;
        const matching = rows.filter((row) => terms.some((word) => (row.title + " " + row.snippet).toLowerCase().includes(word)));
        const found = usable(matching.length ? matching : rows);
        if (!found) continue;
        found.fallback = !matching.length;
        return found;
      } catch (_) { /* try the next top feed */ }
    }
  }
  throw httpError(502, failures[0] || "No news came back.");
}

/* Brave answers datacenter addresses with a captcha now and then, so the web
   lens falls back to Dogpile and then to Bing before it gives up. */
async function webLens(query, page) {
  const failures = [];
  for (const lens of [braveLens, dogpileLens, bingLens]) {
    try {
      const data = await lens(query, page);
      const results = rankResults(data.results, query, { keepMicrosoft: 2 });
      return { ...data, results, more: Boolean(data.more && results.length >= 10) };
    } catch (err) {
      failures.push(String((err && err.message) || "did not answer").replace(/\s*Try again in a moment\.?$/i, ""));
    }
  }
  throw httpError(502, failures[0] + " The backup lenses did not answer either.");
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
  if (!query && tab !== "news") return json({ query: "", tab, page, results: [] });

  const cacheable = tab !== "ask";
  const cacheKey = cacheable
    ? new Request("https://yoph-search-cache.internal/v3/" + tab + "/" + page + "/" + encodeURIComponent(query.toLowerCase()), { method: "GET" })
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
  else if (tab === "wiki") body = await wikiLens(query, page);
  else if (tab === "site") body = await siteSearch(query, env);
  else if (tab === "ask") body = await askLens(query, bearer(req), env);
  else if (tab === "news") body = await newsLens(query);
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
