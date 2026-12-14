import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDdg,
  parseGoogle,
  parseMarginalia,
  parseYahooCom,
  parseYahooJp,
  rssRows,
  weatherQuery,
} from "../worker/src/index.js";
import { rankWebResults } from "../ranking.js";

test("Yahoo Japan cards become web rows", () => {
  const rows = parseYahooJp(`
    <div class="sw-Card Algo Algo-anotherSuggest">
      <a href="https://www.cdc.gov/autism/about/index.html" class="sw-Card__titleInner">
        <h3 class="sw-Card__titleMain">About Autism Spectrum Disorder</h3>
      </a>
      <p class="sw-Card__summary">CDC explains autism spectrum disorder.</p>
    </div>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://www.cdc.gov/autism/about/index.html");
  assert.equal(rows[0].title, "About Autism Spectrum Disorder");
  assert.match(rows[0].snippet, /CDC explains/);
});

test("Yahoo US redirects resolve to the publisher", () => {
  const rows = parseYahooCom(`
    <div class="algo">
      <h3 class="title"><a href="https://r.search.yahoo.com/_ylt=x/RU=https%3A%2F%2Fwww.nhs.uk%2Fconditions%2Fautism%2F/RK=2/RS=x">Autism - NHS</a></h3>
      <div class="compText"><p>NHS guide to autism.</p></div>
    </div>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://www.nhs.uk/conditions/autism/");
  assert.equal(rows[0].title, "Autism - NHS");
});

test("Google result links unwrap /url?q=", () => {
  const rows = parseGoogle(`
    <div class="g">
      <a href="/url?q=https%3A%2F%2Fwww.cdc.gov%2Fautism%2F&sa=U"><h3>Autism | CDC</h3></a>
      <div class="VwiC3b">CDC explains autism.</div>
    </div>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://www.cdc.gov/autism/");
  assert.equal(rows[0].title, "Autism | CDC");
});

test("DuckDuckGo redirects unwrap uddg and keep snippets", () => {
  const rows = parseDdg(`
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.nhs.uk%2Fconditions%2Fautism%2F">Autism - NHS</a>
    <a class="result__snippet">NHS guide to autism.</a>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://www.nhs.uk/conditions/autism/");
  assert.match(rows[0].snippet, /NHS guide/);
});

test("Marginalia headings and summaries become rows", () => {
  const rows = parseMarginalia(`
    <h2><a href="https://www.nhs.uk/conditions/autism/">Autism - NHS</a></h2>
    <p>NHS guide to autism.</p>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://www.nhs.uk/conditions/autism/");
  assert.equal(rows[0].title, "Autism - NHS");
});

test("Bing RSS items become web rows", () => {
  const rows = rssRows(`<rss><channel><item>
    <title>Autism - Wikipedia</title>
    <link>https://en.wikipedia.org/wiki/Autism</link>
    <description>Autism is a condition.</description>
  </item></channel></rss>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://en.wikipedia.org/wiki/Autism");
  assert.equal(rows[0].title, "Autism - Wikipedia");
  assert.match(rows[0].snippet, /Autism is a condition/);
});

test("weather queries are reduced to a place before retrying", () => {
  assert.equal(weatherQuery("london weather forecast"), "weather london");
  assert.equal(weatherQuery("weather in berlin"), "weather berlin");
  assert.equal(weatherQuery("london weather forecast 2026"), "weather london");
  assert.equal(weatherQuery("autism"), "");
});

test("a query word does not match inside a longer word", () => {
  const rows = [
    { title: "Check or delete your Chrome browsing history", url: "https://support.google.com/chrome/answer/95589", snippet: "Manage history in Chrome." },
    { title: "History of Rome - Wikipedia", url: "https://en.wikipedia.org/wiki/History_of_Rome", snippet: "The history of Rome spans centuries." },
  ];
  const ranked = rankWebResults(rows, "history of rome");
  assert.equal(ranked[0].url, "https://en.wikipedia.org/wiki/History_of_Rome");
  assert.ok(!ranked.some((row) => /Chrome browsing history/.test(row.title)));
});

test("broad query words keep their close variants", () => {
  const bus = rankWebResults([
    { title: "Sandusky Transit System", url: "https://www.cityofsandusky.com/transit", snippet: "" },
  ], "bus");
  assert.equal(bus.length, 1);

  const dancing = rankWebResults([
    { title: "Dance - Wikipedia", url: "https://en.wikipedia.org/wiki/Dance", snippet: "Dance is an art form." },
  ], "dancing");
  assert.equal(dancing.length, 1);

  const classes = rankWebResults([
    { title: "Dance School in Longmont", url: "https://example.com/dance-school", snippet: "Lessons for adults." },
  ], "dancing classes");
  assert.equal(classes.length, 1);
});
