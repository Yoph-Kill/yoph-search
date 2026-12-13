import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  cleanUrl,
  focusQuery,
  hostOf,
  providerQuery,
  rankResults,
  rankWebResults,
} from "../ranking.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures");

function fixture(query) {
  const file = fs.readdirSync(fixtures).find((name) => {
    const data = JSON.parse(fs.readFileSync(path.join(fixtures, name), "utf8"));
    return String(data.query || "").toLowerCase() === query.toLowerCase();
  });
  assert.ok(file, "missing fixture for " + query);
  return JSON.parse(fs.readFileSync(path.join(fixtures, file), "utf8"));
}

function ranked(query, options = { keepMicrosoft: 2, allowMicrosoftFallback: true }) {
  return rankResults(fixture(query).results, query, options);
}

function hosts(rows, count = rows.length) {
  return rows.slice(0, count).map((row) => hostOf(row.url));
}

function text(row) {
  return (row.title + " " + row.snippet + " " + row.url).toLowerCase();
}

test("providerQuery moves the place before the weather word", () => {
  assert.equal(providerQuery("weather london"), "london weather forecast");
  assert.equal(providerQuery("weather in New York"), "New York weather forecast");
  assert.equal(providerQuery("temperature london"), "london weather forecast");
  assert.equal(providerQuery("what's the weather in Tokyo"), "Tokyo weather forecast");
  assert.equal(providerQuery("recipe pancakes"), "pancakes recipe");
  assert.equal(providerQuery("recipe pancakes easy"), "pancakes easy recipe");
  assert.equal(providerQuery("weather"), "weather");
});

test("focusQuery asks for a tutorial or an example only when it helps", () => {
  assert.equal(focusQuery("git rebase"), "git rebase tutorial");
  assert.equal(focusQuery("react useEffect"), "react useEffect example");
  assert.equal(focusQuery("javascript array map"), "js array map example");
  assert.equal(focusQuery("weather london"), "");
  assert.equal(focusQuery("climate change"), "");
  assert.equal(focusQuery("git rebase tutorial"), "");
});

test("cleanUrl strips tracking and resolves Bing redirects", () => {
  assert.equal(
    cleanUrl("https://example.com/a?utm_source=x&msockid=1&id=7#top"),
    "https://example.com/a?id=7",
  );
  assert.equal(
    cleanUrl("https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdl&ntb=1"),
    "https://example.com/page",
  );
});

test("navigational queries keep the official site first and cap one domain", () => {
  const github = ranked("github");
  assert.equal(hostOf(github[0].url), "github.com");
  assert.ok(hosts(github, 5).filter((host) => host === "github.com").length <= 3);
  assert.ok(!hosts(github, 3).includes("facebook.com"));

  const amazon = ranked("amazon");
  assert.equal(hostOf(amazon[0].url), "amazon.com");
  assert.ok(!/sign in|login/i.test(amazon[0].title));
  assert.ok(!hosts(amazon, 3).includes("facebook.com"));

  const youtube = ranked("youtube");
  assert.equal(hostOf(youtube[0].url), "youtube.com");
  assert.ok(!hosts(youtube, 5).includes("facebook.com"));

  const facebook = ranked("facebook");
  assert.equal(hostOf(facebook[0].url), "facebook.com");
});

test("product and brand searches prefer the maker over resellers", () => {
  assert.ok(hostOf(ranked("macbook air m4")[0].url).endsWith("apple.com"));
  assert.equal(hostOf(ranked("samsung galaxy s25")[0].url), "samsung.com");
  assert.equal(hostOf(ranked("python download")[0].url), "python.org");
  assert.ok(!hosts(ranked("python download"), 3).some((host) => /softonic|filehorse/.test(host)));
  assert.equal(hostOf(ranked("node.js download")[0].url), "nodejs.org");
});

test("definition, health and science searches lift reference sources", () => {
  assert.ok(["en.wikipedia.org", "britannica.com"].includes(hostOf(ranked("who is ada lovelace")[0].url)));
  assert.ok(["cdc.gov", "mayoclinic.org", "clevelandclinic.org"].includes(hostOf(ranked("symptoms of flu")[0].url)));
  assert.ok(/nasa\.gov|britannica\.com|noaa\.gov/.test(hostOf(ranked("climate change")[0].url)));
  assert.ok(ranked("what is ai").slice(0, 3).some((row) => /britannica|wikipedia|ibm/.test(hostOf(row.url))));
});

test("coding searches answer the exact API, not a generic language page", () => {
  const grid = ranked("css grid");
  assert.ok(/developer\.mozilla\.org|w3schools\.com/.test(hostOf(grid[0].url)));
  assert.ok(grid.slice(0, 3).every((row) => text(row).includes("grid")));

  const map = ranked("js array map example");
  assert.equal(hostOf(map[0].url), "developer.mozilla.org");
  assert.ok(map.slice(0, 3).every((row) => text(row).includes("map")));

  const rebase = ranked("git rebase tutorial");
  assert.ok(rebase.slice(0, 3).every((row) => text(row).includes("rebase")));

  const effect = ranked("react useEffect example");
  assert.ok(effect.slice(0, 3).every((row) => text(row).includes("useeffect")));
});

test("a thin coding answer is repaired by MDN docs", () => {
  const bing = fixture("javascript array map").results;
  const mdn = JSON.parse(fs.readFileSync(path.join(fixtures, "mdn-array-map.json"), "utf8")).results;
  const rows = rankResults([...mdn, ...bing], "javascript array map", { keepMicrosoft: 2 });
  assert.equal(hostOf(rows[0].url), "developer.mozilla.org");
  assert.ok(rows.slice(0, 3).every((row) => text(row).includes("map")));
});

test("weather and recipe queries drop results for the wrong place or dish", () => {
  assert.equal(ranked("weather london").length, 0);
  const london = ranked("London weather forecast");
  assert.ok(london.slice(0, 5).every((row) => text(row).includes("london")));
  assert.equal(ranked("recipe pancakes").length, 0);
  const pancakes = ranked("pancakes recipe");
  assert.ok(pancakes.slice(0, 5).every((row) => text(row).includes("pancake")));
});

test("unrelated provider answers are dropped instead of shown", () => {
  assert.equal(ranked("yoph search test1").length, 0);
  assert.equal(ranked("cloudflare workers pricing").length, 0);
});

test("login and shopping searches keep their intent", () => {
  const gmail = ranked("gmail login");
  assert.equal(hostOf(gmail[0].url), "accounts.google.com");
  assert.ok(/login/.test(text(gmail[0])));

  const flights = ranked("cheap flights to paris");
  assert.ok(flights.slice(0, 5).every((row) => text(row).includes("paris")));
  assert.ok(hosts(flights, 10).filter((host) => host === "kayak.com").length <= 3);
});

test("duplicate URLs and near-identical titles are removed", () => {
  const rows = ranked("best pizza near me");
  assert.equal(new Set(rows.map((row) => row.url)).size, rows.length);
  const keys = rows.map((row) => hostOf(row.url) + "|" + row.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").slice(0, 60));
  assert.equal(new Set(keys).size, keys.length);
});

test("Microsoft pages are demoted only when the query is not about Microsoft", () => {
  const rows = [
    { title: "Climate change - Microsoft", url: "https://www.microsoft.com/climate", snippet: "climate change" },
    { title: "Climate change - Wikipedia", url: "https://en.wikipedia.org/wiki/Climate_change", snippet: "climate change" },
    { title: "Climate change - NASA", url: "https://science.nasa.gov/climate-change/", snippet: "climate change" },
    { title: "Climate change - NOAA", url: "https://www.noaa.gov/climate", snippet: "climate change" },
    { title: "Climate change - Britannica", url: "https://www.britannica.com/science/climate-change", snippet: "climate change" },
    { title: "Climate change - EPA", url: "https://www.epa.gov/climate-change", snippet: "climate change" },
  ];
  assert.ok(!rankResults(rows, "climate change").some((row) => hostOf(row.url) === "microsoft.com"));
  const about = rankResults(rows, "microsoft climate change");
  assert.ok(about.some((row) => hostOf(row.url) === "microsoft.com"));
});

test("ranking stays fast on a full result page", () => {
  const data = fixture("python list comprehension");
  const started = performance.now();
  for (let i = 0; i < 2000; i += 1) {
    rankResults(data.results, "python list comprehension", { keepMicrosoft: 2 });
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1200, "ranking took " + Math.round(elapsed) + "ms for 2000 pages");
});

test("backend web ranking resolves a phrase to the matching Wikipedia article", () => {
  const rows = [
    {
      title: "Copilot in Outlook: New agentic experiences for email and calendar",
      url: "https://www.microsoft.com/en-us/microsoft-365/blog/copilot-outlook",
      snippet: "Copilot is coming to Outlook to help you manage email and calendar.",
    },
    {
      title: "Running - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Running",
      snippet: "Running is a method of terrestrial locomotion allowing humans to move quickly on foot.",
    },
    {
      title: "Running Up That Hill - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Running_Up_That_Hill",
      snippet: "Running Up That Hill is a song by the English singer-songwriter Kate Bush.",
    },
    {
      title: "Runner's World",
      url: "https://www.runnersworld.com/",
      snippet: "Training plans, gear reviews and race results.",
    },
  ];
  const out = rankWebResults(rows, "running up a hill");
  assert.equal(hostOf(out[0].url), "en.wikipedia.org");
  assert.match(out[0].title, /Running Up That Hill/i);
  assert.ok(!out.some((row) => /microsoft\.com/.test(hostOf(row.url))));
  assert.ok(!out.some((row) => /Copilot in Outlook/i.test(row.title)));
  assert.ok(!out.some((row) => /runnersworld/.test(hostOf(row.url))));
});

test("backend web ranking drops a lone row that matches no query word", () => {
  const rows = [{
    title: "Copilot in Outlook: New agentic experiences",
    url: "https://www.microsoft.com/en-us/microsoft-365/blog/copilot-outlook",
    snippet: "Email and calendar help from Copilot.",
  }];
  assert.equal(rankWebResults(rows, "running up a hill").length, 0);
});

test("backend web ranking keeps Microsoft when the query is about Microsoft", () => {
  const rows = [
    {
      title: "Microsoft 365 Copilot",
      url: "https://www.microsoft.com/en-us/microsoft-365/copilot",
      snippet: "Copilot for Microsoft 365 works across Word, Excel and Outlook.",
    },
    {
      title: "Copilot - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Copilot",
      snippet: "A copilot is a second pilot who assists the pilot in command.",
    },
  ];
  const out = rankWebResults(rows, "microsoft copilot");
  assert.ok(out.some((row) => /microsoft\.com$/.test(hostOf(row.url))));
});

test("backend web ranking rewards the exact query phrase", () => {
  const rows = [
    {
      title: "Hill running techniques",
      url: "https://example.org/hill-running",
      snippet: "Tips for running hill sessions.",
    },
    {
      title: "Running up a hill: a beginner's guide",
      url: "https://example.com/running-up-a-hill",
      snippet: "How to start running up a hill without burning out.",
    },
  ];
  const out = rankWebResults(rows, "running up a hill");
  assert.equal(out[0].url, "https://example.com/running-up-a-hill");
});

test("backend web ranking drops rows that only match a generic query word", () => {
  const rows = [
    {
      title: "THE BEST 10 ITALIAN RESTAURANTS IN MOBILE, AL",
      url: "https://www.yelp.com/search?find_desc=Italian",
      snippet: "Search the best Italian restaurants in Mobile.",
    },
    {
      title: "Yoph Search",
      url: "https://yoph-kill.github.io/yoph-search/",
      snippet: "Search the web.",
    },
  ];
  const out = rankWebResults(rows, "yoph search");
  assert.ok(out.length > 0);
  assert.ok(out.every((row) => /yoph/.test((row.title + " " + row.url).toLowerCase())));
});

test("backend web ranking does not let a side article beat the main answer for a single word", () => {
  const rows = [
    {
      title: "AI agent - Wikipedia",
      url: "https://en.wikipedia.org/wiki/AI_agent",
      snippet: "An AI agent is a software agent that performs tasks using artificial intelligence.",
    },
    {
      title: "AI safety - Wikipedia",
      url: "https://en.wikipedia.org/wiki/AI_safety",
      snippet: "AI safety is a field of research about the safety of artificial intelligence systems.",
    },
    {
      title: "What is AI? | SNHU",
      url: "https://www.snhu.edu/about-us/newsroom/stem/what-is-ai",
      snippet: "Artificial intelligence (AI) is the ability of machines to perform tasks that normally require human intelligence.",
    },
    {
      title: "Artificial intelligence (AI) | Definition, Examples, Types | Britannica",
      url: "https://www.britannica.com/technology/artificial-intelligence",
      snippet: "Artificial intelligence (AI), the ability of a computer or robot to perform tasks commonly associated with intelligent beings.",
    },
  ];
  const out = rankWebResults(rows, "what is ai");
  assert.ok(!/AI agent/.test(out[0].title), "a side article should not lead: " + out[0].title);
});

test("backend web ranking keeps a relevant reference row that matches one subject word", () => {
  const rows = [
    {
      title: "Burr mill",
      url: "https://en.wikipedia.org/wiki/Burr_mill",
      snippet: "A burr mill, or burr grinder, is a mill used to grind food products.",
    },
    {
      title: "Coffee preparation",
      url: "https://en.wikipedia.org/wiki/Coffee_preparation",
      snippet: "Coffee preparation is the process of making liquid coffee using roasted coffee beans.",
    },
    {
      title: "Best Buy | Official Online Store",
      url: "https://www.bestbuy.com/",
      snippet: "Shop Best Buy for electronics, computers and appliances.",
    },
    {
      title: "BEST Definition & Meaning - Merriam-Webster",
      url: "https://www.merriam-webster.com/dictionary/best",
      snippet: "Dec 5, 2026 · In the best of all possible worlds.",
    },
  ];
  const out = rankWebResults(rows, "best coffee grinder 2026");
  assert.ok(out.some((row) => /Burr mill/.test(row.title)));
  assert.ok(out.some((row) => /Coffee preparation/.test(row.title)));
  assert.ok(!out.some((row) => /bestbuy|merriam-webster/.test(hostOf(row.url))));
});

test("backend web ranking keeps the subject word of a define query", () => {
  const rows = [
    {
      title: "DEFINE Definition & Meaning - Merriam-Webster",
      url: "https://www.merriam-webster.com/dictionary/define",
      snippet: "Define definition: to state or set forth the meaning of.",
    },
    {
      title: "Serendipity - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Serendipity",
      snippet: "Serendipity is an unplanned fortunate discovery.",
    },
    {
      title: "SERENDIPITY Definition & Meaning - Merriam-Webster",
      url: "https://www.merriam-webster.com/dictionary/serendipity",
      snippet: "The meaning of SERENDIPITY is the faculty of finding valuable things not sought for.",
    },
  ];
  const out = rankWebResults(rows, "define serendipity");
  assert.ok(!/^DEFINE Definition/.test(out[0].title), "the word 'define' should not lead: " + out[0].title);
  assert.ok(out.some((row) => /Serendipity/.test(row.title)));
});
