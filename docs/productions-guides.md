# Productions planning guides (/guides/) and the virtualagency-os fold

Thirteen guides and a hub live at `westpeekproductions.com/guides/`. Four were the hidden root guides
(they now 301 to `/guides/<slug>`); nine are new. All thirteen were rewritten, not copied, from the
retired virtualagency-os site.

## What the repo does
- `sites/productions/guides/` holds the pages. They carry no `data-edit` marks and are not in `SITE_PAGES`
  (site-words editor), so the 4 old entries were removed from `functions/_lib/site-words/config.mjs`. That
  also removes their `_routes.json` entries, which is what lets the `_redirects` 301s apply (Pages does not
  apply `_redirects` to Functions routes).
- `sites/productions/_redirects`: the 4 old guide URLs and their `.html` twins, one hop.
- `sites/productions/llms.txt` follows https://llmstxt.org. The sitemap is built from the pages by `scripts/build.mjs`.
- `docs/virtualagency-301-map.txt`: the rows the old domain must send (source path, absolute target, 301).
  The peer repo (`seq23/WPP-llm`) owns its own 410s and applies this map.
- `scripts/validate_guides.mjs` (CI step "Validate guides") fails on a missing part, a copied 12-word run
  against the pinned old source, a chain in the redirects, a missing nav or footer link, and more.
  `scripts/test_guides_check.mjs` proves each check red on its own failure.

## Land-day checklist (Tue 12 Jan 2027, fallback 19 Jan; needs Scooter's nod)
1. Cloudflare zone for westpeekproductions.com: add a Redirect Rule, hostname equals `www.westpeekproductions.com`
   to `https://westpeekproductions.com` + path, 301, preserve query string. It cannot live in `_redirects`
   (Pages `_redirects` has no host-level redirects). Check after: `curl -sI https://www.westpeekproductions.com/ | head -3`
   expect `301` and `location: https://westpeekproductions.com/`.
2. Google Search Console: read it first (baseline), resubmit the sitemap, request indexing for `/guides/`.
   Bing: IndexNow for the 14 URLs.
3. In the WPP-llm repo (peer-owned): switch schedules off, apply the 301 map and the 410s, then archive
   the repo after 4 Feb 2027.
4. Take a 4-week baseline (impressions, clicks, indexed guide pages) before judging the move.
5. The virtualagency-os domain renewal is a money call that is hers: it lapses 4 Feb 2027 unless she decides otherwise.

## Docs used
- https://developers.cloudflare.com/pages/configuration/redirects/ (only 301/302/303/307/308 and proxy 200, no host rules)
- https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes
- https://developers.google.com/search/docs/appearance/structured-data/article
- https://llmstxt.org
