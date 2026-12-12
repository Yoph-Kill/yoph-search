# Yoph Search

A small, free search engine for the open web. The page is static on GitHub
Pages; a Cloudflare Worker aggregates the sources. It keeps no profile unless
you sign in.

**Live:** <https://yoph-kill.github.io/yoph-search/>

## What it searches

| Lens | Sources |
|---|---|
| Web | Marginalia, Hacker News, GitHub, arXiv, Open Library, iTunes, Wikipedia |
| Images | Openverse and Wikimedia Commons |
| News | Google News RSS, with GDELT as a fallback |

The Web lens is a mix, not one index. Marginalia supplies the general web;
Hacker News adds links, GitHub adds repositories, arXiv adds papers, Open
Library adds books, iTunes adds media and Wikipedia adds encyclopedia
articles. Each source is capped so one fast feed cannot crowd out the rest.

No provider needs an API key. Some free APIs throttle Cloudflare's shared
addresses, so a source can drop out of a search; the rest still answer.

## Pages

The home page is blank: a mark, the search bar and an AI mode toggle. It has no
header or footer. Submitting a query opens the results page, where the same
search bar sits at the top and the results are a clean list. The account is a
small icon in the top right corner on both pages.

Links in results open in a new tab.

## URL parameters

The URL is the state, so every search can be linked or bookmarked:

```
?q=quiet+rooms              query, Web lens
?q=signal&tab=images        Images lens
?q=weather&tab=news         News lens
?q=yoph&page=2              second page of Web results
```

`q` is the query, `tab` is one of `web`, `images` or `news`, and `page` is a
page number from 1 to 10. The page writes these back on every search and
restores them on load.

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
GET  /api/search?q=&tab=&page=   aggregate a lens
GET  /api/me                     verify a Yoph account token
GET  /api/history                signed-in search history
POST /api/history                add one query
DELETE /api/history              clear the account history
GET  /api/health
```

It caches each lens in the Cloudflare Cache API, keeps a daily upstream
allowance in D1 (`budget`), and verifies account tokens through a service
binding to the existing Yoph Cloud Worker. No provider key is required.

## Local development

```bash
python3 -m http.server 12000          # the page at http://localhost:12000
cd worker && npm install
npx wrangler dev                      # the Worker on :8787
```

Deploy the Worker with
`CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy`.

## Source

<https://github.com/Yoph-Kill/yoph-search>
