/* Yoph Search — the Worker.
 *
 * One backend for the static page. It does three things:
 *   1. answers the web lens by merging several scrapes — Bing's HTML page and
 *      RSS feed, Yahoo US and Japan, Google, DuckDuckGo, Wikipedia and
 *      Marginalia — and falls back to Brave (through Jina) and Dogpile when
 *      that page is thin, then ranks the merged list with reference sites
 *      such as Wikipedia lifted; keeps Openverse/Commons for images and the
 *      Wikipedia summary when it has one,
 *   2. checks a Yoph account token against the existing Yoph Cloud Worker,
 *   3. keeps a small search history for signed-in people in D1.
 *
 * No provider here needs a key. Bing and Wikipedia are the reliable sources
 * from Cloudflare's network; Yahoo, Google and DuckDuckGo are best-effort;
 * Brave and Dogpile are the last fallbacks. If every web source is blocked,
 * the reply says so and the page shows the reason.
 */

import { bingTarget, cleanUrl, focusQuery, hostOf, inspectQuery, isThin, providerQuery, rankResults, rankWebResults } from "../../ranking.js";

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
    timeout: 12000,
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
    timeout: 10000,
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

/* Bing also serves its result list as RSS. That feed is cleaner than the HTML
   page (no ads, no "Copilot in Outlook" promo blocks) and parses the same way
   as the news feeds, so it is a second, independent Bing scrape. */
async function bingRssLens(query, page = 1) {
  const first = (page - 1) * 10 + 1;
  const target = "https://www.bing.com/search?q=" + encodeURIComponent(query)
    + "&format=rss&count=20&first=" + first;
  const res = await get(target, {
    headers: { "User-Agent": BROWSER_UA, Accept: "application/rss+xml, application/xml, text/xml" },
    timeout: 15000,
  });
  if (!res.ok) throw httpError(502, "Bing RSS answered " + res.status + ".");
  const rows = rssRows(await res.text(), 20);
  if (!rows.length) throw httpError(502, "Bing RSS returned no usable web results.");
  /* The RSS feed ignores `first`, so it only ever carries one page. */
  return { results: rows, more: false };
}

/* Marginalia is an independent index of small, non-commercial sites. It is a
   best-effort lens: it answers some queries with results and others with a
   help page, so an empty answer is normal and never blocks the other lenses. */
async function marginaliaLens(query, page = 1) {
  const target = "https://search.marginalia.nu/search?query=" + encodeURIComponent(query)
    + (page > 1 ? "&page=" + page : "");
  const res = await get(target, {
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    timeout: 8000,
  });
  if (!res.ok) throw httpError(502, "Marginalia answered " + res.status + ".");
  const html = (await res.text()).slice(0, 1200000);
  const rows = parseMarginalia(html);
  if (!rows.length) throw httpError(502, "Marginalia returned no usable web results.");
  return { results: rows.map((row) => ({ ...row, source: "Marginalia" })), more: false };
}

/* Wikipedia as a web source. Its own search ranks the article that matches the
   query, so "running up a hill" resolves to "Running Up That Hill" instead of
   a page that only shares the word "running". */
async function wikipediaWeb(query, page = 1) {
  const data = await wikipedia(query, 5, page);
  return {
    results: data.results.map((row) => ({ ...row, source: "Wikipedia" })),
    more: false,
  };
}

/* ---------------------------------------------------------- web providers */

function absoluteUrl(href, base) {
  const link = String(href == null ? "" : href).replace(/&amp;/g, "&").trim();
  try { return new URL(link, base).toString(); } catch (_) { return ""; }
}

function googleTarget(href) {
  const link = String(href == null ? "" : href).replace(/&amp;/g, "&").trim();
  if (!link) return "";
  if (/^\/url\?/i.test(link)) {
    try { return new URL("https://www.google.com" + link).searchParams.get("q") || ""; } catch (_) { return ""; }
  }
  if (/^https?:\/\/(?:www\.)?google\.[^/]+\/url\?/i.test(link)) {
    try { return new URL(link).searchParams.get("q") || ""; } catch (_) { return ""; }
  }
  return /^https?:\/\//i.test(link) && !/^https?:\/\/(?:www\.)?google\./i.test(link) ? link : "";
}

function yahooTarget(href) {
  const link = String(href == null ? "" : href).replace(/&amp;/g, "&").trim();
  if (!/^https?:\/\//i.test(link)) return "";
  if (/r\.search\.yahoo\.com\/_ylt=/i.test(link)) {
    const match = link.match(/\/RU=([^/]+)\//);
    if (match) { try { return decodeURIComponent(match[1]); } catch (_) { return ""; } }
  }
  return /search\.yahoo\./i.test(link) ? "" : link;
}

function duckTarget(href) {
  const link = String(href == null ? "" : href).replace(/&amp;/g, "&").trim();
  if (!link) return "";
  if (/duckduckgo\.com\/l\//i.test(link)) {
    try { return new URL(link, "https://duckduckgo.com").searchParams.get("uddg") || ""; } catch (_) { return ""; }
  }
  return /^https?:\/\//i.test(link) && !/duckduckgo\.com/i.test(link) ? link : "";
}

export function parseGoogle(html) {
  const rows = [];
  const seen = new Set();
  const linkRe = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(html)) && rows.length < 24) {
    const url = googleTarget(match[1]);
    if (!url || seen.has(url)) continue;
    const heading = match[2].match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    if (!heading) continue;
    const title = strip(heading[1]);
    if (!title) continue;
    seen.add(url);
    const after = html.slice(match.index + match[0].length, match.index + match[0].length + 2200);
    const snip = after.match(/<div[^>]+class="[^"]*(?:VwiC3b|aCOpRe|IsZvec|s3v9rd|lyLwlc)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
      || after.match(/<span[^>]+class="[^"]*(?:aCOpRe|VwiC3b)[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    rows.push({ title, url, snippet: clip(strip(snip ? snip[1] : ""), 320), source: hostOf(url) });
  }
  return rows;
}

export function parseYahooCom(html) {
  const rows = [];
  const seen = new Set();
  const blockRe = /<div[^>]+class="[^"]*\balgo\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]+class="[^"]*\balgo\b|<\/ol>|<\/body>|$)/gi;
  let block;
  while ((block = blockRe.exec(html)) && rows.length < 24) {
    const body = block[1];
    const head = body.match(/<h3[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      || body.match(/<a[^>]+href="([^"]+)"[^>]*>[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>/i);
    if (!head) continue;
    const url = yahooTarget(head[1]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const snip = body.match(/<div[^>]+class="[^"]*(?:compText|aAbs)[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)
      || body.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    rows.push({ title: strip(head[2]) || hostOf(url) || url, url, snippet: clip(strip(snip ? snip[1] : ""), 320), source: hostOf(url) });
  }
  if (!rows.length) {
    const fallback = /<h3[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>/gi;
    let match;
    while ((match = fallback.exec(html)) && rows.length < 24) {
      const url = yahooTarget(match[1]);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      rows.push({ title: strip(match[2]) || hostOf(url), url, snippet: "", source: hostOf(url) });
    }
  }
  return rows;
}

export function parseYahooJp(html) {
  const rows = [];
  const seen = new Set();
  const blockRe = /<div[^>]+class="[^"]*\bAlgo\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]+class="[^"]*\bAlgo\b|<\/body>|$)/gi;
  let block;
  while ((block = blockRe.exec(html)) && rows.length < 24) {
    const body = block[1];
    if (/Algo-ad|sw-Card--ad|class="[^"]*\bAd\b/i.test(body.slice(0, 500))) continue;
    const head = body.match(/<a[^>]+href="([^"]+)"[^>]*class="[^"]*sw-Card__titleInner[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
      || body.match(/<a[^>]+class="[^"]*sw-Card__titleInner[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!head) continue;
    const url = absoluteUrl(head[1], "https://search.yahoo.co.jp/");
    if (!/^https?:\/\//i.test(url) || /(?:^|\.)yahoo\.co\.jp$/i.test(hostOf(url)) || seen.has(url)) continue;
    seen.add(url);
    const title = body.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const snip = body.match(/<p[^>]+class="[^"]*(?:summary|description)[^"]*"[^>]*>([\s\S]*?)<\/p>/i)
      || body.match(/<div[^>]+class="[^"]*(?:summary|description)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
      || body.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    rows.push({ title: strip(title ? title[1] : head[2]) || hostOf(url), url, snippet: clip(strip(snip ? snip[1] : ""), 320), source: hostOf(url) });
  }
  return rows;
}

export function parseDdg(html) {
  const rows = [];
  const seen = new Set();
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(html)) && rows.length < 24) {
    const url = duckTarget(match[1]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const after = html.slice(match.index, match.index + 1800);
    const snip = after.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    rows.push({ title: strip(match[2]) || hostOf(url), url, snippet: clip(strip(snip ? snip[1] : ""), 320), source: hostOf(url) });
  }
  return rows;
}

export function parseMarginalia(html) {
  const rows = [];
  const seen = new Set();
  const blockRe = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>([\s\S]*?)(?=<h2|$)/gi;
  let block;
  while ((block = blockRe.exec(html)) && rows.length < 12) {
    const url = absoluteUrl(block[1], "https://search.marginalia.nu/");
    if (!/^https?:\/\//i.test(url) || /(?:^|\.)marginalia\.nu$/i.test(hostOf(url)) || seen.has(url)) continue;
    seen.add(url);
    const snip = block[3].match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    rows.push({ title: strip(block[2]) || hostOf(url), url, snippet: clip(strip(snip ? snip[1] : ""), 320), source: hostOf(url) });
  }
  return rows;
}

function googleLens(query, page = 1) {
  const target = "https://www.google.com/search?q=" + encodeURIComponent(query)
    + "&num=10&hl=en&gl=us&pws=0&start=" + ((page - 1) * 10);
  return get(target, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.google.com/",
      "Cache-Control": "no-cache",
    },
    timeout: 10000,
  }).then(async (res) => {
    if (!res.ok) throw httpError(502, "Google answered " + res.status + ".");
    const html = (await res.text()).slice(0, 1500000);
    if (/enablejs|unusual traffic|sorry\/index/i.test(html) && !/\/url\?q=/.test(html)) {
      throw httpError(502, "Google asked for JavaScript.");
    }
    const rows = parseGoogle(html);
    if (!rows.length) throw httpError(502, "Google returned no usable web results.");
    return { results: rows, more: rows.length >= 10 };
  });
}

function yahooLens(query, page = 1) {
  const start = (page - 1) * 10 + 1;
  const headers = {
    "User-Agent": BROWSER_UA,
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
  };
  const us = get("https://search.yahoo.com/search?p=" + encodeURIComponent(query) + "&b=" + start + "&pz=10&ei=UTF-8", { headers, timeout: 8000 })
    .then(async (res) => {
      if (!res.ok) throw httpError(502, "Yahoo answered " + res.status + ".");
      const rows = parseYahooCom((await res.text()).slice(0, 1500000));
      if (!rows.length) throw httpError(502, "Yahoo returned no usable web results.");
      return { results: rows, more: rows.length >= 10 };
    });
  const jp = get("https://search.yahoo.co.jp/search?p=" + encodeURIComponent(query) + "&b=" + start + "&ei=UTF-8", { headers, timeout: 10000 })
    .then(async (res) => {
      if (!res.ok) throw httpError(502, "Yahoo Japan answered " + res.status + ".");
      const rows = parseYahooJp((await res.text()).slice(0, 1500000));
      if (!rows.length) throw httpError(502, "Yahoo Japan returned no usable web results.");
      return { results: rows, more: rows.length >= 10 };
    });
  return Promise.any([us, jp]).catch(() => { throw httpError(502, "Yahoo and Yahoo Japan did not answer."); });
}

function ddgLens(query, page = 1) {
  const offset = (page - 1) * 10;
  const target = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query) + (offset ? "&s=" + offset : "");
  return get(target, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
    },
    timeout: 10000,
  }).then(async (res) => {
    if (!res.ok) throw httpError(502, "DuckDuckGo answered " + res.status + ".");
    const html = (await res.text()).slice(0, 1200000);
    if (!/result__a/i.test(html)) throw httpError(502, "DuckDuckGo asked for a browser.");
    const rows = parseDdg(html);
    if (!rows.length) throw httpError(502, "DuckDuckGo returned no usable web results.");
    return { results: rows, more: rows.length >= 10 };
  });
}

async function collectLenses(lenses, query, page, budget, waitAll = false) {
  const collected = [];
  const failures = [];
  let settled = 0;
  let finish;
  const enough = new Promise((resolve) => { finish = resolve; });
  lenses.forEach(async (lens) => {
    try {
      const data = await lens(query, page);
      if (data && Array.isArray(data.results) && data.results.length) {
        collected.push({ lens, data });
        if (!waitAll && collected.length === 1) setTimeout(finish, 900);
        if (!waitAll && collected.length >= 2) finish();
      } else {
        failures.push((lens.name || "A search engine") + " returned no results.");
      }
    } catch (err) {
      failures.push(String((err && err.message) || "A search engine failed."));
    } finally {
      settled += 1;
      if (settled === lenses.length) finish();
    }
  });
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(resolve, budget); });
  await Promise.race([enough, deadline]);
  clearTimeout(timer);
  return { collected, failures };
}

/* News arrives as RSS. Google News covers a query and Bing is the fallback;
   the BBC feed answers a bare "news" when both are blocked. */
export function rssRows(xml, limit = 12) {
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

/* MDN's own search answers web-platform questions when Bing returns a generic
   language page. It is only a thin-answer fallback, so a normal Brave result
   never waits for it. */
const MDN_QUERY = /\b(?:javascript|js|typescript|css|html|dom|web\s*api|array|object|string|function|promise|async|await|fetch|map|filter|reduce|event|element|node|useeffect|usestate|usememo|usecallback|useref|usecontext|usereducer)\b/i;

async function mdnLens(query) {
  const target = "https://developer.mozilla.org/api/v1/search?q=" + encodeURIComponent(query) + "&locale=en-US";
  const res = await get(target, { headers: { "User-Agent": UA, Accept: "application/json" }, timeout: 8000 });
  if (!res.ok) throw httpError(502, "MDN answered " + res.status + ".");
  const data = await res.json().catch(() => null);
  const documents = (data && data.documents) || [];
  return documents.slice(0, 3).map((doc) => ({
    title: String(doc.title || "MDN"),
    url: "https://developer.mozilla.org" + String(doc.mdn_url || ""),
    snippet: clip(strip(doc.summary || ""), 280),
    source: "MDN",
  })).filter((row) => /^https:\/\/developer\.mozilla\.org\//.test(row.url));
}

async function mdnFastLens(query) {
  const rows = await mdnLens(query);
  if (!rows.length) throw httpError(502, "MDN returned no usable web results.");
  return { results: rows, more: false };
}

const WEATHER_WORDS = /\b(?:weather|forecast|temperature|temperatures|rain|snow|sunny|cloudy|wind|humidity|today|tomorrow|tonight|this week|weekend)\b/gi;

export function weatherQuery(query) {
  const text = String(query || "");
  if (!text.match(WEATHER_WORDS)) return "";
  const place = text
    .replace(WEATHER_WORDS, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/^\s*in\s+/i, "")
    .replace(/\s+in\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return place ? "weather " + place : "";
}

/* The web lens asks several independent engines at once. Bing RSS, Yahoo
   (US and Japan) and Google are the fast set; if they all fail, Dogpile,
   Marginalia, Wikipedia and the old Brave proxy are tried in turn. */
async function webLens(query, page) {
  const failures = [];
  const profile = inspectQuery(query);
  const weather = weatherQuery(query);
  const asked = profile.intents.has("weather") && weather ? weather : query;
  const wantsWikipedia = profile.meaningful.length >= 2
    && !profile.intents.has("local")
    && !profile.intents.has("shopping")
    && !profile.intents.has("weather")
    && !profile.intents.has("coding");
  const fast = page === 1
    ? [bingRssLens, yahooLens, googleLens, ddgLens, bingLens].concat(
      wantsWikipedia ? [wikipediaWeb] : [],
      MDN_QUERY.test(query) ? [mdnFastLens] : [],
    )
    : [yahooLens, googleLens, ddgLens];
  const first = await collectLenses(fast, asked, page, 5000);
  failures.push(...first.failures);
  let collected = first.collected;

  if (!collected.length) {
    const slow = page === 1
      ? [dogpileLens, marginaliaLens, wikiLens, braveLens]
      : [braveLens];
    for (const lens of slow) {
      try {
        const data = await lens(asked, page);
        if (data && Array.isArray(data.results) && data.results.length) {
          collected = [{ lens, data }];
          break;
        }
      } catch (err) {
        failures.push(String((err && err.message) || "A backup search engine failed."));
      }
    }
  }

  if (!collected.length) {
    throw httpError(502, (failures[0] || "No search engine answered.") + " All search engines failed.");
  }

  let rows = [];
  for (const { data } of collected) rows.push(...data.results);

  if (page === 1 && !profile.intents.has("weather") && isThin(rows, query)) {
    const focus = focusQuery(query);
    if (focus && focus !== asked) {
      try {
        const second = await bingLens(focus, page);
        if (second.results.length) rows = rows.concat(second.results);
      } catch (_) { /* keep the first answers */ }
    }
    if (MDN_QUERY.test(query)) {
      try {
        const docs = await mdnLens(query);
        if (docs.length) rows = docs.concat(rows);
      } catch (_) { /* keep the engine answers */ }
    }
  }

  let results = rankWebResults(rows, query);
  if (results.length < 3) {
    const rewrites = [...new Set([providerQuery(query), weatherQuery(query)])]
      .filter((rewrite) => rewrite && rewrite !== asked);
    for (const rewrite of rewrites) {
      try {
        const alt = await bingRssLens(rewrite, page);
        if (alt.results.length) {
          rows = rows.concat(alt.results);
          results = rankWebResults(rows, query);
          if (results.length >= 3) break;
        }
      } catch (_) { /* keep the first answers */ }
    }
  }

  /* A broad query can be answered by only one engine, and that engine may
     return fewer than a full page. Ask the engines that did not win the race
     before falling back to Wikipedia, so the page still fills ten rows. */
  let extra = [];
  if (results.length < 10) {
    const used = new Set(collected.map(({ lens }) => lens));
    const more = [bingRssLens, yahooLens, googleLens, ddgLens, bingLens, marginaliaLens]
      .filter((lens) => !used.has(lens));
    if (more.length) {
      const backfill = await collectLenses(more, asked, page, 2500, true);
      failures.push(...backfill.failures);
      extra = backfill.collected;
      for (const { data } of extra) rows.push(...data.results);
      results = rankWebResults(rows, query);
    }
  }
  if (results.length < 10) {
    for (const wikiPage of [page, page + 1]) {
      try {
        const wiki = await wikiLens(asked, wikiPage);
        if (!wiki.results.length) continue;
        rows = rows.concat(wiki.results);
        results = rankWebResults(rows, query);
        if (wiki.more) extra.push({ data: wiki });
        if (results.length >= 10) break;
      } catch (_) { /* no answer left */ }
    }
  }
  /* Last resort: keep the engine rows the strict ranker dropped, so a thin
     answer does not become "No results". */
  if (results.length < 10) {
    const seen = new Set(results.map((row) => cleanUrl(row.url || row.href || "")));
    for (const row of rankResults(rows, query)) {
      const url = cleanUrl(row.url || row.href || "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      results.push(row);
      if (results.length >= 24) break;
    }
  }
  const more = (collected.some(({ data }) => data.more) || extra.some(({ data }) => data.more))
    && results.length >= 10;
  return { results, more };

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
    ? new Request("https://yoph-search-cache.internal/v20/" + tab + "/" + page + "/" + encodeURIComponent(query.toLowerCase()), { method: "GET" })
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
