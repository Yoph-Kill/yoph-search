# Yoph Search

A small, free search engine for the open web. The page is static on GitHub
Pages; a Cloudflare Worker aggregates the sources. It keeps no profile unless
you sign in.

**Live:** <https://yoph-kill.github.io/yoph-search/>

## What it searches

| Lens | Sources | Needs an account |
|---|---|---|
| Web | Marginalia, Hacker News, GitHub, arXiv, Open Library, iTunes, Wikipedia | no |
| Images | Openverse and Wikimedia Commons | no |
| News | Google News RSS, with GDELT as a fallback | no |
| Wiki | Wikipedia, with summaries and pictures | no |
| Site | every room in the Yoph building | no |
| Ask | the Yoph assistant (Gemini grounding / Tavily through Yoph Cloud) | yes |

The Web lens is a mix, not one index. Marginalia supplies the general web;
Hacker News adds links, GitHub adds repositories, arXiv adds papers, Open
Library adds books, iTunes adds media and Wikipedia adds encyclopedia
articles. Each source is capped so one fast feed cannot crowd out the rest.

No provider needs an API key. Some free APIs throttle Cloudflare's shared
addresses, so a source can drop out of a search; the rest still answer.

## URL parameters

The URL is the state, so every search can be linked or bookmarked:

```
?q=quiet+rooms              query, Web lens
?q=signal&tab=images        Images lens
?q=weather&tab=news         News lens
?q=yoph&tab=wiki&page=2     second page of Wiki results
?q=what+is+yoph&tab=ask     Ask lens (signs in first)
```

`q` is the query, `tab` is one of `web`, `images`, `news`, `wiki`, `site`,
`ask`, and `page` is a page number from 1 to 10. The page writes these back on
every search and restores them on load and on back/forward.

## Account

The account is the same Yoph account used across the Yoph Suite. Sign in from
the header. New accounts are created on the suite's signup page
(`https://yoph-kill.github.io/yoph-tools/signup.html`); Yoph Search only signs
in, it does not create accounts.

The page talks to the existing Yoph Cloud Worker
(`https://yoph.yoph-tools.workers.dev/`) for `auth.login`, `auth.session` and
`auth.logout`, and stores the session token in `localStorage` under
`yoph.token`.

Signed-in people get the Ask lens and a search history. The history is stored
in the Yoph Search D1 database and can be cleared from the account panel.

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
npx wrangler dev                      # the Worker at http://localhost:8787
npx wrangler d1 execute yoph-search --local --file=./schema.sql
```

The page points at the deployed Worker. To use a local Worker, change `API` in
`search.js` to `http://localhost:8787`.

## Deploy

```bash
cd worker
npx wrangler d1 execute yoph-search --remote --file=./schema.sql
npx wrangler deploy
```

GitHub Pages serves the repository root. Push to `main`; there is no build step.

## Design

The page uses the Yoph Suite design system. `site.css` is the suite stylesheet
from `Yoph-Kill/yoph-tools`; `styles.css` adds the search layout. White
surfaces, the terracotta accent, Inter, pills, cards, hairline borders and a
light/dark theme. Vanilla HTML, CSS and JavaScript, with no build step and no
framework.
