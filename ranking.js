/* Shared result cleaning and ranking for Yoph Search.
 *
 * The static page and the Worker both import this module so a result list is
 * ordered the same way whichever lens answered. It has no DOM or Worker
 * dependencies and is safe to run in a browser, a Worker, or Node.
 */

const TRACKING_PARAMS = new Set([
  "msockid", "gclid", "fbclid", "mc_cid", "mc_eid", "cmpid", "oc",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
  "at_medium", "at_campaign", "ref_src", "ref_url",
]);

const MS_HOST = /(^|\.)(?:microsoft\.com|microsoft365\.com|msn\.com|bing\.com|office\.com|office\.net|live\.com|outlook\.com|windows\.com|windowsupdate\.com|microsoftonline\.com|sharepoint\.com|xbox\.com|azure\.com)$/i;
const MS_QUERY = /\b(?:microsoft|windows(?:\s+(?:10|11|8|7|xp|vista|server|update|os|laptop|pc|computer|download|activation|key|iso|install|installer|defender|terminal|powershell|explorer|search|store|media|player|movie|photos|calendar|mail|copilot|365))?|msn|bing|outlook|excel|onedrive|sharepoint|xbox|azure|powerpoint|microsoft\s*365|office\s*365|microsoft\s*office|ms\s*office|office\s+(?:suite|app|software|install|download|update|login|365)|microsoft\s*word|ms\s*word|microsoft\s*teams|visual\s*studio|surface\s*(?:pro|laptop|book|go|hub)|copilot|internet\s*explorer|microsoft\s*edge)\b/i;

const STOPWORDS = new Set((
  "a an and are as at be been being but by can could did do does doing for from " +
  "had has have having he her here hers him his how i if in into is it its just " +
  "me more most my no not of on or our out over own same she should so some such " +
  "than that the their them then there these they this those to too under until up " +
  "very was we were what when where which while who whom why will with would you your"
).split(" "));

const MULTI_SUFFIX = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "co.jp", "ne.jp", "or.jp",
  "com.au", "net.au", "org.au", "co.nz", "co.in", "com.br", "com.mx",
  "co.za", "com.tr", "com.cn", "com.tw", "co.kr", "com.sg", "com.hk",
]);

const OPEN_SUFFIX = new Set([
  "github.io", "gitlab.io", "netlify.app", "vercel.app", "pages.dev",
  "workers.dev", "blogspot.com", "wordpress.com", "medium.com",
]);

const WEATHER_WORDS = new Set([
  "weather", "forecast", "temperature", "temperatures", "rain", "snow",
  "sunny", "climate", "today", "tomorrow", "week", "hourly", "daily",
]);

const NAVIGATIONAL = new Map([
  ["github", "github.com"], ["youtube", "youtube.com"], ["facebook", "facebook.com"],
  ["instagram", "instagram.com"], ["twitter", "twitter.com"], ["x", "x.com"],
  ["amazon", "amazon.com"], ["reddit", "reddit.com"], ["wikipedia", "wikipedia.org"],
  ["google", "google.com"], ["gmail", "google.com"], ["maps", "google.com"],
  ["netflix", "netflix.com"], ["spotify", "spotify.com"], ["chatgpt", "chatgpt.com"],
  ["openai", "openai.com"], ["stackoverflow", "stackoverflow.com"],
  ["stack", "stackoverflow.com"], ["npm", "npmjs.com"], ["pypi", "pypi.org"],
  ["python", "python.org"], ["node", "nodejs.org"], ["nodejs", "nodejs.org"],
  ["react", "react.dev"], ["docker", "docker.com"], ["cloudflare", "cloudflare.com"],
  ["microsoft", "microsoft.com"], ["apple", "apple.com"], ["tesla", "tesla.com"],
  ["linkedin", "linkedin.com"], ["tiktok", "tiktok.com"], ["discord", "discord.com"],
  ["twitch", "twitch.tv"], ["paypal", "paypal.com"], ["ebay", "ebay.com"],
  ["walmart", "walmart.com"], ["target", "target.com"],
  ["bestbuy", "bestbuy.com"], ["nike", "nike.com"], ["adidas", "adidas.com"],
  ["booking", "booking.com"], ["airbnb", "airbnb.com"], ["expedia", "expedia.com"],
  ["kayak", "kayak.com"], ["yelp", "yelp.com"], ["tripadvisor", "tripadvisor.com"],
  ["espn", "espn.com"], ["nba", "nba.com"], ["nfl", "nfl.com"], ["bbc", "bbc.com"],
  ["cnn", "cnn.com"], ["nytimes", "nytimes.com"], ["reuters", "reuters.com"],
  ["yahoo", "yahoo.com"], ["bing", "bing.com"], ["duckduckgo", "duckduckgo.com"],
  ["openhands", "openhands.dev"], ["yoph", "yoph-kill.github.io"],
  ["macbook", "apple.com"], ["iphone", "apple.com"], ["ipad", "apple.com"],
  ["samsung", "samsung.com"], ["galaxy", "samsung.com"], ["pixel", "google.com"],
  ["thinkpad", "lenovo.com"], ["surface", "microsoft.com"], ["kindle", "amazon.com"],
]);

const INTENT_RULES = [
  ["weather", /\b(?:weather|forecast|temperature|rain|snow|humidity|wind)\b/i],
  ["definition", /^(?:who|what)\s+(?:is|are|was|were)\b|\b(?:define|definition|meaning|synonym)\b/i],
  ["howto", /^(?:how\s+(?:to|do|does|can|should)\b|how\b)|\b(?:tutorial|guide|steps|instructions)\b/i],
  ["review", /\b(?:review|reviews|vs|versus|comparison|best|top|rating|benchmark)\b/i],
  ["pricing", /\b(?:price|prices|pricing|cost|costs|how much|subscription|plans?|fees?)\b/i],
  ["news", /\b(?:news|latest|today|breaking|update|updates|2025|2026)\b/i],
  ["shopping", /\b(?:buy|shop|deal|deals|discount|coupon|cheap|flights?|hotels?|booking)\b/i],
  ["health", /\b(?:symptom|symptoms|disease|treatment|cure|health|medical|flu|covid|pain|doctor|medicine)\b/i],
  ["coding", /\b(?:javascript|js|typescript|python|java|c\+\+|c#|css|html|react|vue|angular|node|nodejs|api|array|function|code|programming|sql|git|docker|linux|bash|regex|json|http|useeffect|usestate|usememo|usecallback|useref|usecontext|usereducer)\b/i],
  ["recipe", /\b(?:recipe|recipes|cook|cooking|bake|baking|ingredients?)\b/i],
  ["local", /\b(?:near me|nearby|in my area|around me)\b/i],
];

const AUTHORITY = [
  [/(^|\.)(?:wikipedia\.org)$/i, 3],
  [/(^|\.)(?:britannica\.com|merriam-webster\.com|cambridge\.org|dictionary\.com|vocabulary\.com)$/i, 3],
  [/(^|\.)(?:nasa\.gov|noaa\.gov|who\.int|cdc\.gov|nih\.gov|nhs\.uk|mayoclinic\.org|clevelandclinic\.org|epa\.gov|weather\.gov|metoffice\.gov\.uk)$/i, 4],
  [/(^|\.)(?:nationalgeographic\.com|history\.com|smithsonianmag\.com|loc\.gov|archives\.gov|si\.edu)$/i, 3],
  [/\.(?:gov|edu)$/i, 2],
  [/(^|\.)(?:bbc\.com|bbc\.co\.uk|reuters\.com|apnews\.com|nytimes\.com|theguardian\.com|wsj\.com|npr\.org)$/i, 2],
];

const INTENT_AUTHORITY = {
  coding: [
    [/(^|\.)(?:developer\.mozilla\.org)$/i, 11],
    [/(^|\.)(?:docs\.python\.org|python\.org)$/i, 6],
    [/(^|\.)(?:nodejs\.org|react\.dev|typescriptlang\.org|go\.dev|rust-lang\.org|php\.net|ruby-lang\.org|vuejs\.org|angular\.io)$/i, 5],
    [/(^|\.)(?:stackoverflow\.com)$/i, 4],
    [/(^|\.)(?:github\.com|git-scm\.com|atlassian\.com|css-tricks\.com|web\.dev)$/i, 3],
    [/(^|\.)(?:realpython\.com|programiz\.com|freecodecamp\.org|digitalocean\.com)$/i, 2],
    [/(^|\.)(?:w3schools\.com)$/i, 2],
    [/(^|\.)(?:geeksforgeeks\.org|javatpoint\.com|tutorialspoint\.com)$/i, 0],
  ],
  health: [
    [/(^|\.)(?:cdc\.gov|nih\.gov|nhs\.uk|who\.int|mayoclinic\.org|clevelandclinic\.org)$/i, 5],
    [/(^|\.)(?:healthline\.com|webmd\.com|verywellhealth\.com|medicalnewstoday\.com)$/i, 2],
  ],
  weather: [
    [/(^|\.)(?:weather\.gov|metoffice\.gov\.uk)$/i, 5],
    [/(^|\.)(?:weather\.com|accuweather\.com|wunderground\.com|timeanddate\.com|bbc\.com|weathernetwork\.com|weathernews\.jp)$/i, 4],
  ],
  review: [
    [/(^|\.)(?:pcmag\.com|techradar\.com|tomsguide\.com|tomshardware\.com|gsmarena\.com|wired\.com|cnet\.com|rtings\.com|notebookcheck\.net|trustedreviews\.com|wirecutter\.com|nytimes\.com)$/i, 3],
  ],
  definition: [
    [/(^|\.)(?:wikipedia\.org|britannica\.com|merriam-webster\.com|cambridge\.org|dictionary\.com|vocabulary\.com)$/i, 6],
  ],
  news: [
    [/(^|\.)(?:bbc\.com|bbc\.co\.uk|reuters\.com|apnews\.com|nytimes\.com|theguardian\.com|wsj\.com|npr\.org|cnn\.com)$/i, 3],
  ],
  shopping: [
    [/(^|\.)(?:amazon\.com|walmart\.com|target\.com|bestbuy\.com|ebay\.com|etsy\.com)$/i, 2],
    [/(^|\.)(?:booking\.com|expedia\.com|kayak\.com|airbnb\.com|skyscanner\.com|tripadvisor\.com)$/i, 2],
  ],
  howto: [
    [/(^|\.)(?:wikihow\.com)$/i, 2],
    [/(^|\.)(?:youtube\.com)$/i, 1],
    [/(^|\.)(?:allrecipes\.com|foodnetwork\.com|marthastewart\.com|realsimple\.com|recipetineats\.com|seriouseats\.com|bonappetit\.com)$/i, 2],
  ],
};

const REFERENCE_HOST = /(^|\.)(?:wikipedia\.org|britannica\.com|merriam-webster\.com|cambridge\.org|dictionary\.com|vocabulary\.com|nasa\.gov|noaa\.gov|who\.int|cdc\.gov|nih\.gov|nhs\.uk|mayoclinic\.org|clevelandclinic\.org|nationalgeographic\.com|history\.com|smithsonianmag\.com|loc\.gov|archives\.gov|si\.edu)$/i;

/* Words that describe the shape of a query rather than its subject. A row that
   only matches these ("search", "best", "near") is not about the query. */
const GENERIC_TERMS = new Set((
  "search online best top free cheap near nearby review reviews guide " +
  "download news weather price prices cost buy shop deal deals login sign " +
  "signin signup official site website info define definition meaning means " +
  "synonym synonyms antonym antonyms translate translation translated " +
  "reviewed tested compare comparison versus vs history"
).split(" "));

const SPAM_HOST = /(^|\.)(?:pinterest\.[a-z.]+|quora\.com|answers\.com|ehow\.com|slideshare\.net|scribd\.com|coursehero\.com|chegg\.com|brainly\.[a-z.]+|studocu\.com|bartleby\.com|numerade\.com|justanswer\.com|fixya\.com)$/i;
const SOCIAL_HOST = /(^|\.)(?:facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|threads\.net|linkedin\.com|reddit\.com|youtube\.com)$/i;
const AGGREGATOR_HOST = /(^|\.)(?:msn\.com|news\.google\.com|news\.yahoo\.com|bing\.com|flipboard\.com|smartnews\.com|feedspot\.com|newsnow\.co\.uk)$/i;
const REDIRECT_HOST = /^(?:l|m|upload|apps|amc|qr|ir|stage|www3|beta|preview)\./i;
const DOWNLOAD_FARM = /(^|\.)(?:softonic\.com|filehorse\.com|softpedia\.com|filehippo\.com|uptodown\.com|malavida\.com|apkpure\.com)$/i;
const LOGIN_TEXT = /\b(?:sign in|sign-in|log in|login|sign up|sign-up|register|create (?:an )?account)\b/i;
const ERROR_PAGE = /\b(?:verify (?:that )?you are (?:a )?(?:real )?user|are you a robot|captcha|access denied|page not found|404 not found|enable javascript|just a moment|request blocked|too many requests)\b/i;
const LOW_VALUE_PATH = /\/(?:gp\/aag|gp\/help|gp\/seller|gp\/redirect|gp\/r\.html|gp\/aw)\//i;
const LOGIN_PATH = /\/(?:login|signin|sign-in|signup|sign-up|register|auth|account|password)(?:\/|$|\?)/i;

const SYNONYMS = {
  login: ["login", "log in", "sign in", "signin", "sign-in"],
  signup: ["sign up", "signup", "register", "registration", "create account"],
  price: ["price", "pricing", "cost", "costs", "fee", "fees"],
  buy: ["buy", "shop", "purchase", "order"],
  download: ["download", "installer", "install"],
  tutorial: ["tutorial", "guide", "how to"],
  review: ["review", "reviews", "rating", "tested"],
  map: ["map", "maps", "directions"],
  news: ["news", "latest", "headlines", "breaking"],
  cheap: ["cheap", "cheapest", "budget", "affordable"],
  recipe: ["recipe", "recipes"],
  weather: ["weather", "forecast", "temperature"],
  dance: ["dance", "dances", "dancing"],
  dancing: ["dancing", "dance", "dances", "dancin"],
  bus: ["bus", "buses", "transit", "transport", "transportation", "coach"],
  class: ["class", "classes", "lesson", "lessons", "course", "courses"],
  classes: ["classes", "class", "lesson", "lessons", "course", "courses"],
};

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeText(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function hasExactTerm(hay, term) {
  if (!term) return false;
  if (/^[a-z0-9]+$/.test(term)) {
    return new RegExp("(?:^|[^a-z0-9])" + escapeRe(term) + "(?:$|[^a-z0-9])").test(hay);
  }
  return hay.includes(term);
}

function hasTerm(hay, term) {
  if (!term) return false;
  const variants = SYNONYMS[term] || [term];
  return variants.some((variant) => hasExactTerm(hay, variant));
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch (_) { return ""; }
}

function siteKey(host) {
  const labels = String(host || "").replace(/^www\./, "").toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const last2 = labels.slice(-2).join(".");
  const last3 = labels.slice(-3).join(".");
  if (MULTI_SUFFIX.has(last2) || OPEN_SUFFIX.has(last2)) return last3;
  return last2;
}

export function bingTarget(href) {
  const link = String(href || "").replace(/&amp;/g, "&");
  if (!/^https?:\/\//i.test(link)) return "";
  if (!/bing\.com\/ck\/a/i.test(link)) return link;
  const match = link.match(/[?&]u=a1([^&]+)/);
  if (!match) return "";
  const b64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
  try { return atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)); } catch (_) { return ""; }
}

export function cleanUrl(value) {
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

export function displayUrl(url) {
  try {
    const u = new URL(cleanUrl(url));
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname === "/" ? "" : u.pathname;
    return host + path + (u.search || "");
  } catch (_) { return String(url || ""); }
}

export function providerQuery(query) {
  const q = String(query || "").trim().replace(/[?!.]+$/, "");
  if (!q) return q;
  const weather = q.match(/^(?:what(?:'s| is) the\s+)?(?:weather|forecast|temperature)(?:\s+forecast)?(?:\s+(?:in|for|at|of))?\s+(.+)$/i);
  if (weather && weather[1].trim()) return weather[1].trim() + " weather forecast";
  const recipe = q.match(/^(?:recipe|recipes)\s+(.+)$/i);
  if (recipe && recipe[1].trim()) return recipe[1].trim() + " recipe";
  return q;
}

export function focusQuery(query) {
  const q = String(query || "").trim();
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return "";
  if (/\b(?:tutorial|guide|example|examples|docs|documentation|reference|how to)\b/i.test(q)) return "";
  const framework = /\b(?:react|vue|angular|javascript|js|typescript|python|java|node|nodejs|css|html|api|array|function|hook|useeffect|usestate|usememo|usecallback|useref|usecontext|usereducer)\b/i.test(q);
  const tool = /\b(?:git|docker|linux|bash|sql|regex|json|http)\b/i.test(q);
  if (!framework && !tool) return "";
  let base = q;
  if (/\bjavascript\b/i.test(q) && !/\b(?:react|vue|angular|node|nodejs)\b/i.test(q)) {
    base = base.replace(/\bjavascript\b/gi, "js");
  }
  return base + (framework ? " example" : " tutorial");
}

function analyzeQuery(query) {
  const q = String(query || "").trim();
  const lower = normalizeText(q);
  const terms = lower.match(/[a-z0-9][a-z0-9'+#.-]*/g) || [];
  const meaningful = [...new Set(terms.filter((term) => term.length > 1 && !STOPWORDS.has(term)))];
  const intents = new Set();
  for (const [name, re] of INTENT_RULES) if (re.test(lower)) intents.add(name);
  const words = lower.split(/\s+/).filter(Boolean);
  const brand = words.length && words.length <= 3
    ? NAVIGATIONAL.get(words[0]) || NAVIGATIONAL.get(words.slice(0, 2).join(" ")) || ""
    : "";
  return { q, lower, terms, meaningful, intents, brand, words };
}

/* Small read-only view of the query analysis for callers outside this module
   (the Worker uses it to decide whether a query wants a reference article). */
export function inspectQuery(query) {
  const analysis = analyzeQuery(query);
  return { meaningful: analysis.meaningful, intents: analysis.intents, brand: analysis.brand };
}

function authorityFor(host, site, intent, brand) {
  let score = 0;
  if (brand && (site === brand || host === brand || host.endsWith("." + brand))) score += 20;
  for (const [re, value] of AUTHORITY) if (re.test(host)) { score += value; break; }
  for (const name of intent) {
    for (const [re, value] of INTENT_AUTHORITY[name] || []) {
      if (re.test(host)) { score += value; break; }
    }
  }
  return score;
}

function resultText(row) {
  return normalizeText([row.title, row.snippet, row.url].filter(Boolean).join(" "));
}

function coverageOf(row, meaningful) {
  if (!meaningful.length) return 1;
  const title = normalizeText(row.title);
  const snippet = normalizeText(row.snippet);
  const url = normalizeText(row.url);
  const hay = title + " " + snippet + " " + url;
  let matched = 0;
  let inTitle = 0;
  for (const term of meaningful) {
    if (hasTerm(title, term)) inTitle += 1;
    if (hasTerm(hay, term)) matched += 1;
  }
  return { matched, inTitle, total: meaningful.length, hay, title };
}

function scoreRow(row, index, analysis, options = {}) {
  const { meaningful, lower, intents, brand } = analysis;
  const title = normalizeText(row.title);
  const snippet = normalizeText(row.snippet);
  const url = normalizeText(row.url);
  const host = hostOf(row.url);
  const site = siteKey(host);
  const path = (() => { try { return new URL(row.url).pathname; } catch (_) { return "/"; } })();
  const hay = title + " " + snippet + " " + url;
  const cov = coverageOf(row, meaningful);
  const total = cov.total;

  let score = Math.max(0, 12 - index * 0.9);
  let drop = false;

  if (ERROR_PAGE.test(title + " " + snippet) || /^https?:\/\//i.test(String(row.title || "").trim())) {
    return { row, score: -100, drop: true };
  }

  if (total) {
    const coverage = cov.matched / total;
    const titleCoverage = cov.inTitle / total;
    score += coverage * 10 + titleCoverage * 8;
    if (cov.matched === total) score += 3;
    if (cov.matched === 0) {
      score -= 20;
      if (total >= 2) drop = true;
    } else if (coverage < 0.5) {
      score -= 8;
      /* The Worker keeps a row that matches one subject word (the caller's
         distinctive-word check is stricter); the page keeps the old rule. */
      if (!options.lenientCoverage && cov.matched <= 1 && total >= 3) drop = true;
    }
    if (cov.inTitle === total) score += 2;
  }

  if (analysis.q.length > 2 && title.includes(lower)) score += 5;
  else if (analysis.q.length > 2 && snippet.includes(lower)) score += 2;
  if (meaningful.length && title.startsWith(meaningful[0])) score += 1.5;

  score += authorityFor(host, site, intents, brand);

  if (SPAM_HOST.test(host)) score -= 10;
  if (SOCIAL_HOST.test(host)) {
    if (brand && site === brand) score += 0;
    else if (intents.has("howto") && /youtube\.com$/.test(host)) score += 1;
    else score -= 9;
  }
  if (AGGREGATOR_HOST.test(host)) score -= 6;
  if (REDIRECT_HOST.test(host)) score -= 6;
  if (DOWNLOAD_FARM.test(host)) score -= 6;

  if (!brand && path === "/" && total && cov.matched < total) score -= 2;
  if (/login|sign in|sign-in|signup|sign up|register|account/i.test(lower)) {
    if (LOGIN_PATH.test(path)) score += 12;
  } else {
    if (LOGIN_PATH.test(path)) score -= 4;
    if (LOGIN_TEXT.test(title)) score -= 4;
  }

  if (LOW_VALUE_PATH.test(path)) score -= 12;
  if (/^\/search\/?$/i.test(path)) score -= 3;

  if (intents.has("weather")) {
    const placeTerms = meaningful.filter((term) => !WEATHER_WORDS.has(term));
    if (placeTerms.length) {
      const placeHit = placeTerms.some((term) => hasTerm(hay, term));
      if (placeHit) score += 5;
      else { score -= 25; drop = true; }
    }
  }

  if (intents.has("recipe")) {
    const foodTerms = meaningful.filter((term) => !/^(?:recipe|recipes|cook|cooking|bake|baking|easy|quick|simple|homemade)$/.test(term));
    if (foodTerms.length && !foodTerms.some((term) => hasTerm(hay, term))) {
      score -= 20;
      drop = true;
    }
  }

  if (brand && site === brand && path === "/") score += meaningful.length <= 1 ? 2 : -2;
  if (brand && site !== brand && /^(?:home|index)/.test(path) && total && cov.matched < total) score -= 1;

  if (analysis.intents.has("news") && /\b(?:2020|2021|2022|2023|2024)\b/.test(title + " " + snippet) && !/\b(?:2025|2026)\b/.test(lower)) {
    score -= 1.5;
  }

  if (/\/v?0\.\d+\.\d+\//.test(path)) score -= 5;

  if (!brand && meaningful.length) {
    const label = site.split(".")[0].replace(/[^a-z0-9]/g, "");
    const slug = meaningful.join("").replace(/[^a-z0-9]/g, "");
    if (label && slug && label === slug) score -= 5;
  }

  return { row, score, drop };
}

function chooseWithDiversity(scored, limit) {
  const picked = [];
  const rest = [];
  const perSite = new Map();
  for (const entry of scored) {
    const site = siteKey(hostOf(entry.row.url));
    const count = perSite.get(site) || 0;
    if (count < 3) {
      picked.push(entry.row);
      perSite.set(site, count + 1);
    } else {
      rest.push(entry.row);
    }
    if (picked.length >= limit) break;
  }
  return picked;
}

/* Remove duplicate URLs and near-identical titles before ranking. */
function dedupeRows(list) {
  const seen = new Set();
  const seenTitles = new Set();
  const cleaned = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const url = cleanUrl(row.url || row.href || "");
    const href = cleanUrl(row.href || row.url || "") || url;
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const titleKey = siteKey(hostOf(url)) + "|" + normalizeText(row.title).replace(/[^a-z0-9]+/g, " ").slice(0, 80);
    if (seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
    cleaned.push({ ...row, url, href });
  }
  return cleaned;
}

/* Order a result list for a query.
 *
 * The provider order is a prior, not the answer: each row also earns points
 * for covering the query words, for a matching title, for an authoritative
 * host and for the site the query names. Rows that share a site are capped so
 * one domain cannot fill the page. Microsoft pages keep the old demotion.
 */
export function rankResults(rows, query, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const analysis = analyzeQuery(query);
  const aboutMicrosoft = MS_QUERY.test(String(query || ""));
  const cleaned = dedupeRows(list);

  if (!cleaned.length) return [];

  const scored = cleaned
    .map((row, index) => scoreRow(row, index, analysis))
    .filter((entry) => !entry.drop)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return [];

  let ranked = scored.map((entry) => entry.row);
  if (!aboutMicrosoft) {
    const keep = [];
    const microsoft = [];
    for (const row of ranked) {
      if (MS_HOST.test(hostOf(row.url))) microsoft.push(row);
      else keep.push(row);
    }
    const allowance = options.keepMicrosoft == null ? 2 : options.keepMicrosoft;
    if (keep.length >= 5) ranked = keep;
    else if (keep.length) ranked = keep.concat(microsoft.slice(0, allowance));
    else ranked = options.allowMicrosoftFallback === false ? [] : ranked;
  }

  return chooseWithDiversity(ranked.map((row) => ({ row })), 24);
}

/* Backend-only web ranking for the Worker.
 *
 * It reuses the same cleaning and scoring as rankResults, then adds what the
 * merged multi-engine feed needs: a stronger reference/Wikipedia lift, an
 * exact-phrase reward, a guarantee that a row matching no query word is
 * dropped even when it is the only row, and a Microsoft drop for queries that
 * are not about Microsoft. The static page keeps calling rankResults.
 */
export function rankWebResults(rows, query) {
  const list = Array.isArray(rows) ? rows : [];
  const analysis = analyzeQuery(query);
  const aboutMicrosoft = MS_QUERY.test(String(query || ""));
  const cleaned = dedupeRows(list);
  if (!cleaned.length) return [];

  const phrase = analysis.lower;
  const distinctive = analysis.meaningful.filter((term) =>
    term.length >= 3 && !GENERIC_TERMS.has(term) && !/^(?:19|20)\d{2}$/.test(term));
  const scored = cleaned
    .map((row, index) => {
      const entry = scoreRow(row, index, analysis, { lenientCoverage: true });
      if (entry.drop) return entry;
      const cov = coverageOf(row, analysis.meaningful);
      if (analysis.meaningful.length && cov.matched === 0) {
        return { row, score: -100, drop: true };
      }
      /* A row that only matches the generic part of the query ("search",
         "best", "near") is not about the query. Require one subject word. */
      if (distinctive.length && !distinctive.some((term) => hasTerm(cov.hay, term))) {
        return { row, score: -100, drop: true };
      }
      const host = hostOf(row.url);
      if (cov.matched) {
        /* A topic query with two or more subject words benefits from the
           article Wikipedia picked. For a single word Bing's own article is
           already a good match, so it gets no extra lift. */
        if (/(^|\.)wikipedia\.org$/i.test(host)) entry.score += analysis.meaningful.length >= 2 ? 12 : 0;
        else if (REFERENCE_HOST.test(host)) entry.score += 6;
      }
      if (phrase.length > 3) {
        if (cov.title.includes(phrase)) entry.score += 9;
        else if (cov.hay.includes(phrase)) entry.score += 5;
      }
      if (analysis.meaningful.length >= 2 && cov.matched === analysis.meaningful.length) entry.score += 2;
      if (analysis.meaningful.length >= 2 && cov.inTitle === analysis.meaningful.length) entry.score += 3;
      return entry;
    })
    .filter((entry) => !entry.drop)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return [];

  let ranked = scored.map((entry) => entry.row);
  if (!aboutMicrosoft) {
    const keep = ranked.filter((row) => !MS_HOST.test(hostOf(row.url)));
    if (keep.length) ranked = keep;
  }
  return chooseWithDiversity(ranked.map((row) => ({ row })), 24);
}

export function isThin(results, query) {
  const analysis = analyzeQuery(query);
  if (analysis.meaningful.length < 2 || !results.length) return false;
  const hay = results.map(resultText).join(" ");
  return analysis.meaningful.some((term) => !hasTerm(hay, term));
}
