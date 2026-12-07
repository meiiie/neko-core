# Neko Core — web access

Two layers, simplest first.

## 1. Built-in (no setup, no API key)
- **`web_search`** — pluggable backend, auto-picked: **SearXNG** (if `searxng_url` set) → **Tavily**
  (if `TAVILY_API_KEY` env or `tavily_api_key` config set) → **DuckDuckGo** (default, zero-config).
  Failures walk DOWN the ladder — SearXNG down falls to Tavily (when a key is wired), then DuckDuckGo —
  never straight to the floor. `neko doctor` shows the active one.
- **`web_fetch`** — fetches a URL as clean **Markdown** (deterministic HTML→markdown: keeps headings,
  links, lists; drops nav/footer/scripts — a flat text-strip used to throw links away). A **small page
  comes back whole with NO model call** (fast + cheap — the markdown IS the answer); a **large page
  paginates in resumable 40k-character windows** (`page:N` in the footer), below the agent observation
  guard, instead of truncating and silently dropping the middle; results
  cache ~5 min so pagination doesn't re-download. With a `prompt`/`schema` on a *large* page, a single
  fast model pass still extracts just what you asked (now over clean markdown). *(Size policy + compact
  reads learned from Hermes Agent + lightweight scrapers; our own implementation.)*
  - **Deterministic platform routes** (CODE routes, not a skill the model can ignore, so it can't fumble
    a known URL): a **YouTube** video → its **transcript** via `yt-dlp`; a **GitHub** repo/issue/PR →
    `gh`; an **RSS/Atom** feed → a compact item list. Each falls back to a normal fetch if the tool is
    missing/unauthenticated.
  - **Public X post links** (`x.com/<handle>/status/<id>` or `twitter.com`) use [X's official
    oEmbed endpoint](https://developer.x.com/en/docs/x-for-websites/oembed-api), without cookies or an
    API key. This returns the available text of one post, not a thread, media, or private posts.
    Use the existing `web_search` with `site:x.com` for indexed results, not exhaustive X search.
  - **`scrape_backend: "jina"`** (opt-in) routes through Jina Reader (`r.jina.ai`) which renders public
    JS/SPAs server-side and returns markdown — free + keyless for light use, `JINA_API_KEY` lifts the
    rate limit. PUBLIC pages only (anonymous — no login).

Good for: docs, articles, plain pages, quick lookups, YouTube transcripts, GitHub, feeds. Limits: a
plain fetch renders no JavaScript (use `scrape_backend: "jina"` for public SPAs); **login-required feeds
(FB / X / IG / LinkedIn) need your session** — see §2 (browser MCP) and the `web-reach` skill, which also
warns about the ToS/account-ban risk of automating a logged-in social account. The `web-reading` skill
teaches efficient reads (a11y/markdown first, grab-once, no scroll-churn).

### Reliable extraction: the LLM extracts, code computes
A model is unreliable at exact number transcription and arithmetic — dogfooding caught gpt-oss
reading the VN price "31.990.000đ" as `31`, picking a pricier source when it had already seen a
cheaper one, and producing a wrong sum. The 2026 consensus on reliable extraction is to split the
job: the **LLM only extracts each value VERBATIM** (the price exactly as written), and
**deterministic code parses, sorts, and does min/max/sum/median** — never the model. Don't ask an
LLM to be a calculator; ask it to transcribe, then call one. (Refs: structured-output / agentic-
pattern guides and "why LLMs struggle at math", 2026.)

In practice this lives in `skills/procurement/scripts/price-table.ts` (`parseVnd` + sort + stats +
outlier flags), and the procurement skill tells the model to write prices as verbatim strings and
run it. Because it's deterministic, it's unit-tested (`test/price-table.test.ts`) — the model isn't.
The same principle is the right shape for any future numeric extraction (specs, dates, quantities):
extract verbatim, compute in code.

### Procurement retrieval: identifier cascade + evidence-aware stopping

A broad product description is a discovery query, not a stable identity. Keep a small candidate ledger;
when any result reveals a SKU/MPN/GTIN, pivot the top objective-relevant candidates through the installed
`neko procurement source-plan` command, or `node bin/neko-source.cjs procurement source-plan` when the current
session itself runs from a source checkout without a global `neko`. The helper emits an exact lexical query, an identifier-specific
Websosanh URL, and separate retailer-domain queries. Its default `auto` mode accepts strict SKU/GTIN forms;
pass `--kind sku` for a source-labelled numeric/letter-only SKU, or `--kind mpn` for a manufacturer part
number such as a letter-only or `#`-suffixed MPN. It never joins domains with `OR`: dogfooding on
2026-07-30 showed DuckDuckGo fallback returning no results for long multi-domain queries, then narrowing
`83KY001VVN` to the already-known Xgear merchant and missing FPT/An Khang.

The completion condition is evidence-based: record `hit`, `no_result`, or `blocked` for index, open-web,
and retailer targets; verify up to 3–5 objective-relevant top/bottom candidates on source pages (all
available exact matches when fewer exist); only then run the deterministic price table. Incomplete
coverage changes the claim, not the evidence: say “highest verified
among surveyed sources”, and split the highest public listing from the highest buyable/in-stock offer.
This applies the coverage/sufficiency result from Choubey et al. (ACL 2026), exact cross-step term reuse
observed by Ning et al. (2026), and the context-engineering rule to move brittle workflow logic out of an
expanding prompt and into a small executable helper. Research checkpoint:
`docs/research/procurement-search-sota-2026-07-30.md`.

### One command: `neko setup web`
Stands up the whole SOTA web stack and wires it into config (idempotent, key-safe):
SearXNG in Docker (JSON API on) + the browser MCP (headed real-Chrome). Verifies the JSON
API, then `neko doctor` shows `web_search: searxng`. Sub-targets: `neko setup searxng` /
`neko setup browser`. Browser setup now defaults to managed Chrome through a pinned Chrome DevTools MCP with a
dedicated persistent profile. Use `neko setup browser personal` for Chrome's consented connection
to an existing session, `attach` for the legacy Playwright Extension, or `isolated` for
disposable testing. See the browser identity modes section below. (No Docker? It says
so and you can use a Tavily key instead.) The
manual recipe below is what it automates.

### Managed lifecycle - the Ollama pattern applied to search (2026-07-10)
After setup, the user never touches Docker again. The container has NO restart policy on
purpose: `web_search` **wakes it on demand** (a connection failure triggers one
`docker start` + health poll, then the search retries - first search after idle pays ~5-10s)
and **auto-stops it after `searxng_keepalive` idle minutes** (default 15; `0` = keep running)
- including a process-exit cleanup so a short `neko run` can't leak a running container.
A container Neko did NOT start is never stopped, and Docker Desktop itself is never launched
or killed. Honest boundary: this frees the CONTAINER's RAM between uses; Docker Desktop's own
baseline is the user's call. Daemon down -> the search falls through the ladder fast (~100ms)
instead of blocking. `neko doctor` reports the truth ("container stopped - starts on demand").
Zero-config users with Docker installed get a ONE-TIME tip in web_search results: ask Neko to
run `neko setup web` (the normal bash approval gate applies) and the private backend is theirs.
Why not "SearXNG without Docker"? Measured 2026-07-10: SearXNG has no native-Windows support
(WSL/Docker are the official paths), and a native in-binary multi-engine aggregator is a dead
end today - live probes from a VN residential IP: Bing serves 0 organic results to non-browser
clients, Mojeek walls with a captcha, Brave 429s, Ecosia 403s; only DuckDuckGo's html endpoint
still parses. The anti-bot arms race is exactly what the SearXNG community maintains full-time
- so Neko manages the sidecar instead of reimplementing it.

### Upgrading web_search to SOTA — free, self-hosted (SearXNG)
[browser-search](https://github.com/Johell1NS/browser-search)'s core idea is **SearXNG** — a
metasearch engine that aggregates Google/Bing/DDG/… into one JSON API, free and unlimited. Run one
(Docker) and point Neko at it — no key, no per-source rate limits:

```json
// ~/.neko-core/config.json
{ "searxng_url": "http://localhost:8888", "search_backend": "searxng" }
```

**Working recipe (verified).** The catch: SearXNG **disables the JSON API by default** (and public instances
keep it off), but Neko's backend needs JSON. Enable it in a mounted `settings.yml`:

```yaml
# ~/neko-searxng/settings.yml
use_default_settings: true
server: { secret_key: "change-me", limiter: false }
search: { formats: [html, json] }
```
```bash
docker run -d --name neko-searxng --restart unless-stopped -p 8888:8080 \
  -v "$HOME/neko-searxng:/etc/searxng" searxng/searxng:latest
# verify the JSON API:  curl "http://localhost:8888/search?format=json&q=test"
```
Measured impact (gpt-oss-120b, "iPhone 14 Pro rẻ nhất VN"): DuckDuckGo found a lowest of ~18.3M and missed
the used market; **SearXNG surfaced Chợ Tốt / 24hStore / ClickBuy and found 7.99M** — same model, better
harness. If SearXNG is down, `web_search` falls back to DuckDuckGo automatically.

Or use **Tavily** (search built for agents) with a free key — the no-Docker rung. One command
verifies the key live and wires it into the gitignored user config (redacted by `neko config`):
`neko setup tavily <key>` (get one at https://app.tavily.com), or keep it env-only with
`export TAVILY_API_KEY=tvly-...` (env wins over config). Force a backend with
`"search_backend": "searxng" | "tavily" | "duckduckgo"`.

The rest of browser-search (Camofox / CloakBrowser for anti-bot, JS-heavy pages) is **browser
automation** — that's §2's job. browser-search ships as a `SKILL.md`, so you can drop it straight
into `~/.neko-core/skills/` (Neko loads `.md` skills) and run its Docker tools yourself; Neko needs
no code for that.

## 2. Real browser (JS pages, bot-protected, logged-in) — via MCP
For "real-world" web like ds4-agent (a real, non-headless Chrome that looks human and runs JS),
use a **browser MCP server** — the same way Goose does browser (an MCP/extension, not core). Neko
already speaks MCP, so this needs **no Neko code**, no core bloat, and stays a single binary.

The normal path is one command:

```text
neko setup browser                 # persistent Neko profile; sign in once
neko setup browser attach          # reuse existing Chrome tabs/login through the extension
neko setup browser isolated        # disposable state for tests/untrusted pages
```

The persistent form written to `~/.neko-core/config.json` is:

```json
{
  "mcp_servers": {
    "browser": { "command": "bunx", "args": ["@playwright/mcp@latest", "--browser", "chrome", "--user-data-dir", "~/.neko-core/browser/default"] }
  }
}
```

Then the agent gets the server's browser tools (navigate, click, read, screenshot…) automatically
(`neko mcp` lists them). Attach mode uses Microsoft's Playwright Extension and asks which real tab
to share; it reuses the browser's cookies without copying them into Neko. Do not copy Chrome's
default profile or cookie database. Chrome 136+ intentionally rejects remote debugging against the
default data directory; use the extension or Neko's dedicated profile. A persistent profile has one
browser-process owner; use attach mode when concurrent Neko sessions must share the already-running Chrome.
The dedicated profile persists Chrome's normal cookies, local storage, and related site state for every origin,
not only Facebook. A user still signs in once per service (X, Gmail, GitHub, and so on), and each service remains
free to expire or revoke its own server-side session, request 2FA/checkpoints, or block automation. Persistence
therefore removes Neko's artificial re-login cycle; it cannot promise that a third-party login never expires.

**Why not bake Playwright into Neko's core?** It's a heavy dependency + a ~150MB browser, can't be
verified headlessly, and would break the standalone single binary. MCP is the clean seam (Goose,
Claude Code, and others all do browser this way). Built-in `web_*` covers the simple 90%.

### Neko-owned single-tab bridge (developer preview)

For a Claude/Codex-style one-click attachment with Neko's own permissions and audit surface:

```text
/browser                  # preferred: guided setup/status without leaving the interactive Neko session
neko browser install      # non-TUI fallback + foreground live bridge (never requires Bun/source checkout)
neko browser bridge       # foreground diagnostic; normal Neko sessions auto-start it after setup
neko browser status       # verified stage: offline / bridge / extension / attached tab
neko browser path         # folder to Load unpacked in chrome://extensions
neko browser rotate       # revoke pairing for the next bridge start
```

The extension uses switchable autonomous attach scoped to ordinary http(s) pages, separate click/type grants,
sensitive-field blocking, cross-origin detach, a visible `Neko is using this tab` marker, conservative tab
grouping, and emergency stop. Public Store and
unpacked extension ids are exact config values under `browser_extension_ids`; the bridge never accepts a
wildcard extension Origin. Its redacted attached/offline status may travel inside `/relay`'s E2E-encrypted presence;
cookies, page content and the bridge capability never do. Full design: `BROWSER-BRIDGE.md`.

## Authenticated MCP servers
- **Static token / API key** (works today): add `headers`:
  ```json
  "github": { "url": "https://api.githubcopilot.com/mcp/", "headers": { "Authorization": "Bearer ghp_..." } }
  ```
- **Browser login (OAuth 2.1)** for servers that require it: set `"oauth": true`:
  ```json
  "linear": { "url": "https://mcp.linear.app/mcp", "oauth": true }
  ```
  On first connect Neko opens your browser, captures the redirect on `http://localhost:41789/callback`,
  and stores tokens (with refresh) under `~/.neko-core/mcp-auth/<server>/` — dynamic client
  registration + PKCE via the MCP SDK. The browser-login step runs on your machine.

## Connecting services (Google Drive, GitHub, Slack, …)
Any such integration is an MCP server, and Neko speaks every MCP transport (stdio · http · sse) plus
both auth styles above — so it connects to all of them.

**Google Drive** — two shapes, both supported:
```json
// (a) a local stdio Drive server with Google creds via env:
"gdrive": { "command": "bunx", "args": ["@isaacphi/mcp-gdrive"],
            "env": { "GOOGLE_OAUTH_CREDENTIALS": "C:/path/gcp-oauth.keys.json" } }

// (b) a hosted Drive MCP that uses browser login:
"gdrive": { "url": "https://<hosted-drive-mcp>/mcp", "oauth": true }
```
Then `neko mcp` lists its tools (search/read/list files) and the agent can use them. (Drive needs
your Google credentials — that setup is the server's, not Neko's; the connection itself is verified
the same way as the deepwiki/server-everything servers Neko already talks to.)

## Facebook / Meta (Pages, Messenger, Ads, Instagram)
**Yes — Neko connects to Facebook via MCP, no Neko code.** Mature community servers cover it; pick by
scope:
- [HagaiHen/facebook-mcp-server](https://github.com/HagaiHen/facebook-mcp-server) — Pages: post,
  comment moderation, insights, messaging (30+ tools, stdio).
- [oliverames/meta-mcp-server](https://github.com/oliverames/meta-mcp-server) — 200+ tools (Pages,
  Instagram, Threads, Ads, Commerce, Insights).
- [pipeboard-co/meta-ads-mcp](https://github.com/pipeboard-co/meta-ads-mcp) — Meta/Facebook Ads.

Get a `FACEBOOK_ACCESS_TOKEN` (+ `FACEBOOK_PAGE_ID`) from
[developers.facebook.com/tools/explorer](https://developers.facebook.com/tools/explorer), then add to
`~/.neko-core/config.json` — stdio command + env (Neko passes `env` through to the server):

```json
{
  "mcp_servers": {
    "facebook": {
      "command": "uv",
      "args": ["run", "--with", "mcp[cli]", "--with", "requests", "mcp", "run", "/path/to/facebook-mcp-server/server.py"],
      "env": { "FACEBOOK_ACCESS_TOKEN": "EAAB...", "FACEBOOK_PAGE_ID": "1234567890" }
    }
  }
}
```

`neko mcp` then lists `mcp__facebook__post_to_facebook`, `…__get_post_impressions`,
`…__filter_negative_comments`, etc., and the agent calls them like any other tool. The token is the
server's secret (kept in the gitignored user config / env), never Neko's — same trust model as the
Drive/GitHub servers above. The MCP wiring itself is the exact path verified against
`server-everything` (connect → list → call). Designing a custom server is unnecessary; if you ever
need one, it's just a stdio MCP exposing Graph-API tools — drop it in the same `mcp_servers` block.

## Browser identity modes (1.9.1)

`neko browser managed` (equivalently `neko setup browser managed`) configures
`chrome-devtools-mcp@1.13.0`, with a separate persistent profile under
`~/.neko-core/browser/managed`. This is the default for a new `setup browser`.
Existing configs are not migrated automatically. Restart Neko after setup.
The backend exposes `list_pages`, `new_page`, `navigate_page`, `select_page`,
`close_page` and page-scoped observation/input tools. Use the returned page IDs,
not the currently focused tab. Sign in separately in this browser if needed;
Neko does not copy your personal cookies. Only one session may own this profile;
a profile-in-use error is not permission to kill the other browser.

`neko browser personal` configures the same pinned server with `--autoConnect`.
It requires stable Chrome 144+ and Node 20.19+, 22.12+ or a newer supported LTS.
The owner must enable remote debugging at `chrome://inspect/#remote-debugging`
and accept Chrome's connection dialog. Setup does not enable that setting or
accept the dialog. Refusal/disconnection does not trigger an automatic fallback.
The grant covers **all open tabs in that Chrome session**, not a per-task tab
allowlist. This backend does not enforce ownership of individual personal tabs;
only close tabs the owner authorized. Prefer managed mode and test accounts when
that scope is too broad. Disconnect in Chrome to revoke access; exit Neko to close
its MCP transport. Cancellation cannot undo an already-completed action.

Both modes disable usage statistics, CrUX uploads, arbitrary JavaScript evaluation,
file-URL navigation, network/memory/performance tool categories, automatic
config discovery and update checks. These are reductions in capability, **not an
OS sandbox, a complete data-loss prevention boundary, or universal redaction**.
Pages can contain private data; snapshots/screenshots and permitted interactions
can expose or change it. Existing Neko MCP permission modes still apply: `auto`
allows MCP calls without per-action prompts, `default` asks, `plan` blocks gated
MCP calls. Chrome's session consent remains independent of those modes. Existing
ACP/turn-policy restrictions are not widened. No raw Python REPL is added.

`neko browser status` distinguishes backend configuration from extension status;
it is not a live managed/personal connection test. `neko mcp` checks tool discovery,
then a successful page operation checks actual browser access. A connected MCP
server alone does not prove Chrome is attached.

Compatibility options remain explicit: `setup browser persistent`, `attach`
(Playwright extension), and `isolated` use `@playwright/mcp@0.0.85`.
The existing Neko-owned `browser install`/`bridge` is a separate minimal-permission
single-tab fallback. Neither backend silently switches into a signed-in personal
browser when another backend fails. To disable the configured MCP, use
`neko mcp remove browser`; this does not delete saved browser profiles.

Before claiming a host is verified, test: create two pages, list and select each by
ID, navigate across origins, observe/type/click on a public test form, close only
created pages, restart the managed profile and check persistence, deny/revoke a
personal connection and confirm failure. Browser Use performance comparison is a
separate experiment; no speed/quality improvement is claimed by this integration.

Upstream contracts: [Chrome configuration](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/chrome-devtools-mcp-v1.13.0/docs/configuration.md)
and [Chrome session connection](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session).
