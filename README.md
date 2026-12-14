# Yoph Search

A small, free search engine for the open web. The page is static on GitHub
Pages; it asks a Cloudflare Worker for web results, and the Worker merges
several server-side lenses. It keeps no profile unless you sign in.

**Live:** <https://yoph-kill.github.io/yoph-search/>

## What it searches

| Lens | Sources |
|---|---|
| Web | Worker's merged web lens (Bing RSS/HTML, Yahoo US/Japan, Google, DuckDuckGo, Wikipedia, Marginalia); then Brave through Jina Reader |
| Images | Openverse and Wikimedia Commons |
| News | Keyword card above results (no news tab): Google News RSS, then Bing News (publisher links only), then BBC top stories |


The Web lens runs the fast engines together and returns as soon as one or two
answer, so a slow or blocked provider does not hold up the page. The fast set
is Bing RSS and HTML, Yahoo (US and Japan), Google and DuckDuckGo. Yahoo Japan
is a useful Google-backed fallback when Google itself serves a JavaScript
challenge. If the fast set all fails, the Worker tries Dogpile, Marginalia,
Wikipedia and finally the old Brave-through-Jina reader.

No provider needs an API key. Bing RSS is the most reliable server-side source;
it returns plain XML, so the Worker reads titles, links and descriptions
without a browser. Bing's HTML and redirect links are decoded back to the
publisher. Yahoo's US page and Yahoo Japan are parsed separately, and Yahoo
redirects (`r.search.yahoo.com/.../RU=...`) are unwrapped. Google and
DuckDuckGo are parsed when they return HTML instead of a challenge. The Worker
does not retry a blocked provider on every request; it moves on to the next
engine.

Dogpile is not called from the page: its endpoint sends no CORS headers, so a
browser request can never read the answer. The Worker calls Dogpile server-side
instead, where CORS does not apply. Brave through Jina Reader is the last
fallback; if its reader answers 401 or a captcha, the other engines have
already had a turn.

Only if every engine is blocked does the page ask the user to try again. The
Worker's image sources can also throttle; the rest still answer.

Every list is cleaned and ranked before it is shown. Tracking parameters such
as `msockid` and `utm_*` are removed, Bing's redirect links are resolved to the
publisher, and Microsoft-owned pages (`microsoft.com`, `msn.com`, `bing.com`
and friends) are demoted. When the query is not about Microsoft and at least
five independent results exist, those pages are dropped, so a Bing fallback
cannot fill the page with Microsoft links. The same rule keeps the news card
on publisher stories instead of MSN or Bing wrappers.

Ranking starts from the provider's order but does not trust it. A result also
earns points for covering the query words, for a matching title and URL, for an
authoritative host, and for the site the query names. Spam farms, aggregator
wrappers, login pages on other queries and social pages are pushed down, while
reference, health, science, weather, review and coding sources rise for the
matching intent. One site is capped at three results so a single domain cannot
fill the page. Weather and recipe queries drop results for the wrong place or
dish, and a result that matches almost none of the query is dropped instead of
being shown as a false answer.

Two small query helpers keep the providers focused without changing the page:
`weather london` is asked as `london weather forecast`, `recipe pancakes` as
`pancakes recipe`, and a thin coding answer is retried once as
`git rebase tutorial` or `react useEffect example`. Both helpers live in
`ranking.js`, next to the ranking code, and are covered by the tests.

## Pages

The home page is blank: the Yophuim mark, the search bar and an AI mode toggle.
It has no header or footer. Submitting a query opens the results page, where the
same search bar sits at the top and the results are a clean list. The account is
a small icon in the top right corner on both pages; it shows the account's
picture when the account has one.

Results and their dividing lines fade in one at a time from top to bottom, 0.1
seconds apart. If a Wikipedia article appears in the top ten, its summary card
replaces the ordinary links to that article. The Images lens has no answer
cards. Links in results open in a new tab.

## URL parameters

The URL is the state, so every search can be linked or bookmarked:

```
?q=quiet+rooms              query, Web lens
?q=signal&tab=images        Images lens
?q=yoph&page=2              second page of Web results
```

`q` is the query, `tab` is `web` or `images`, and `page` is a
page number from 1 to 10. The page writes these back on every search and
restores them on load. The **AI mode** tab is not a lens: it hands the query
to Yoph AI in the suite (`ai.html?ask=...`) and opens the conversation there.

A search for a direct answer shows a small card above the results. The card is
chosen by a small intent detector, needs no account, and disappears when the
query changes. Cards carry no title bar or copy button; the answer is the card.
A card only appears when the query clearly asks for one, so a keyword that
happens to sit inside a normal search ("purple rain", "temp job", "the time
machine", "near", "link") never takes the top of the page. The weather, time
and crypto matchers live in `intent.js`; `npm test` drives them directly.
It understands:

- arithmetic (`what is 8+8/5`, `20% of 50`, `sqrt 16`, `2^3`)
- unit conversion (`10 km to miles`, `100 pounds to kg`, `20 c to f`)
- currency (`100 usd to eur`, `€50 to £`)
- weather (`temperature London`, `weather in New York`)
- translation (`translate hello to spanish`, `how do you say hello in french`)
- local time (`time in Tokyo`, `what time is it in London`)
- dates (`what day is it`)
- dictionary (`define serendipity`)
- news (`news`, `climate news`, `latest news about technology`)
- crypto (`bitcoin price`, `eth to eur`)
- Wikipedia summaries (`who is Ada Lovelace`), and any Wikipedia article in the
  top ten web results

Before searching, a small spell checker fixes common typos and asks
LanguageTool for a single safe replacement; ambiguous suggestions and Yoph
brand names are left alone. The corrected query is written back to the URL and
the result count says what it was corrected from. Wikipedia cards show the
article's lead image when Wikipedia has one.

The weather card keeps the current conditions, the next four days and sunrise
and sunset; it no longer sends people away to another page.

## Account

The account is the same Yoph account used across the Yoph Suite. The small icon
in the top right opens **Settings** on the suite
(`https://yoph-kill.github.io/yoph-tools/settings.html#account`); Yoph Search
does not show a second sign-in form.

The page reads the session token the suite stores under `yoph.token`, asks the
existing Yoph Cloud Worker for the account's settings, and follows the theme in
`settings.prefs.theme` (`light`, `dark` or `system`). Signed out, the system
theme is used. There is no local theme toggle.

AI mode on the blank home opens the suite's AI page with the question already
sent (`ai.html?ask=...`), the same mode as Yophuim's new tab.

## Backend

`worker/` is a Cloudflare Worker with one D1 database.

```
GET  /api/search?q=&tab=&page=   image lens, and the Web lens for
                                  API clients and the page
                                  (Bing RSS/HTML, Yahoo US/Japan, Google,
                                  DuckDuckGo, then Dogpile/Marginalia/Wikipedia)
GET  /api/me                     verify a Yoph account token
GET  /api/history                signed-in search history
POST /api/history                add one query
DELETE /api/history              clear the account history
GET  /api/health
```

It caches each Worker lens in the Cloudflare Cache API, keeps a daily upstream
allowance in D1 (`budget`), and verifies account tokens through a service
binding to the existing Yoph Cloud Worker. The web results are cached in the
page for the session. No provider key is required.

## Local development

```bash
python3 -m http.server 12000          # the page at http://localhost:12000
cd worker && npm install
npx wrangler dev                      # the Worker on :8787
```

From the repository root, `npm test` runs the ranking and provider-parser
tests. Ranking cases use the common-search fixtures in `tests/fixtures/`.

Deploy the Worker with
`CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy`.

## Source

<https://github.com/Yoph-Kill/yoph-search>
