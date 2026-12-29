# lnreader-plugins-Extra

<p>
  <img alt="Total number of available plugins" src="https://raw.githubusercontent.com/SlimeofEnd/lnreader-plugins-Extra/plugins/v3.0.0/total.svg">
</p>

Extra plugin repository for [LNReader](https://github.com/LNReader/lnreader) (v3.0.0 compatible), structured after [lnreader/lnreader-plugins](https://github.com/lnreader/lnreader-plugins).

## Add Repository to LNReader

In the LNReader app, go to **Settings → Repositories → Add** and paste:

```
https://raw.githubusercontent.com/SlimeofEnd/lnreader-plugins-Extra/plugins/v3.0.0/.dist/plugins.min.json
```

Pushes to `main` automatically compile, minify, generate the manifest, and publish to the `plugins/v3.0.0` branch via [GitHub Actions](./.github/workflows/publish-plugins.yml).

## Available Plugins

| Plugin | Language | Site | Version | Filters | Notes |
| --- | --- | --- | --- | --- | --- |
| **Cyrisia** (`cyrisia`) | English | https://cyrisia.com/ | `1.2.0` | Type (3), Sort by (7) | Supports web novels (`.txt`, ~59.5k), light novels (`.epub`, ~1.1k), and mixed `.epub`/`.txt` series (~60.6k total). Includes `All Novels` / `Web Novels` / `Light Novels` filter, latest updates, compact `/api/titles` search (folded + multi-word + CJK), full metadata, ratings, `#ch-data` & `.vol-list` chapter lists, pure-JS Hermes-safe EPUB reader using HTTP `Range` requests (skips multi-MB images), `blob()`/`FileReader` fallback for older LNReader builds, truncation checks, and Kobo HTML cleanup. Comics (`.cbz`) are excluded (image archives); Cyrisia hosts no PDFs. |
| **Elscione** (`elscione`) | Multi | https://server.elsci.one/ | `1.2.0` | Collection (5), Server (2) | Multi-language h5ai server (EN/JP/Multi collections, automatic fallback between `server.elsci.one` and `server.elscione.com`). Uses GET HTML-first on mirror, removes forbidden `Origin` header, tolerates missing/string filter options for third-party LNReader-compatible apps, extracts EPUBs via HTTP `Range` requests with `blob()`/`FileReader` fallback, handles Kobo `<script .../>` XHTML and HTML cleanup, and detects Cloudflare challenges. PDF/CBZ/CBR files are skipped. |
| **IReader Repo Directory** (`ireader`) | Multi | https://github.com/IReaderorg/IReader-extensions | `1.2.0` | Native Plugin Settings + Filters (Repo URLs, Repo Mode, Languages, NSFW, Private Save) | Read-only directory adapted from `wasu-code/novel-compat-shosetsu` (`src/all/ireader`). Exposes native LNReader **`pluginSettings`** (Repositories, Select repositories, Filter by language, NSFW, Private Save) inside **Plugin Details → Settings**, persisted in `@libs/storage` (`plugin_db`, never installing APKs on Android). LNReader JS plugins cannot install APKs or execute DEX/Kotlin bytecode via `PathClassLoader`. |
| **NovelUp+** (`novelup`) | 日本語 (Japanese) | https://novelup.plus/ | `1.0.0` | Genre / Category (20), Period (5) | Supports rankings, latest novels, search, paginated TOC (100 eps/page), furigana (`<ruby>`), illustrations, foreword/afterword. Detects AWS WAF challenges and prompts to open in WebView. |
| **Shosetsu Repo Directory** (`shosetsu`) | Multi | https://shosetsu.app/ | `1.2.0` | Native Plugin Settings + Filters (Repo URLs, Repo Mode, Languages, Show IDs, Private Cache) | Read-only directory adapted from `wasu-code/novel-compat-shosetsu` (`src/all/shosetsu`). Exposes native LNReader **`pluginSettings`** (Repositories, Select repositories, Filter by language, Show IDs, Private Cache) inside **Plugin Details → Settings**, caches `.lua` scripts privately in `@libs/storage` (`plugin_db`), rewrites blocked `gitlab.io` icons to raw GitLab, and inspects escaped `.lua` source offline. LNReader cannot execute Lua extensions or register multiple dynamic sources. |
| **Tsundoku Docs** (`tsundoku`) | English | https://tsundoku-otaku.github.io/ | `1.0.0` | — | Direct port of `TsundokuDocs.kt` from `wasu-code/novel-compat-shosetsu` (`src/en/tsundoku`). Lists and searches sidebar documentation pages, reads `og:*` metadata and last-updated timestamps, and extracts cleaned `.main` HTML with absolute links/images. |

## Repository Structure

```text
plugins/<language>/<plugin>.ts   # Standalone plugin TypeScript source files
public/static/src/<code>/<id>/   # 96x96 PNG plugin icons
src/types/                       # LNReader Plugin/Filter/Status TypeScript types
src/libs/                        # @libs/* runtime re-exports (host-provided on Android)
src/lib/                         # Runtime helper implementations for typechecking/tests
scripts/                         # Build, minify (Terser/ES5), manifest, publish, and test scripts
.github/workflows/               # CI checks and automatic publishing to plugins/v3.0.0
```

## Development

**Prerequisites:** Node.js >= 22

```bash
npm install
npm run format:check
npm run lint
npm run typecheck
npm run build:full
npm test
```

### Live-checking a plugin

```bash
npm run check:plugin -- plugins/japanese/novelup.ts
```

> **Note on NovelUp+:** `novelup.plus` uses AWS WAF / CloudFront filtering on datacenter IPs (returns HTTP 403 or HTTP 202 `x-amzn-waf-action: challenge`). The plugin detects these challenges and instructs the user to open the site in LNReader's WebView rather than attempting to bypass them. Offline parser tests live in [`scripts/novelup.test.js`](./scripts/novelup.test.js) and run via `npm test`.

### Manual publish

```bash
npm run publish:plugins
```

### Adding a new plugin

1. Create `plugins/<language>/<plugin>.ts` implementing `Plugin.PluginBase` (import runtime helpers from `@libs/*` and `cheerio`, targeting ES5/Hermes compatibility).
2. Add a 96x96 PNG icon at `public/static/src/<lang-code>/<plugin-id>/icon.png`.
3. Add offline unit tests under `scripts/<plugin>.test.js` using `loadPluginInstance` from `scripts/live-check-plugin.js`.
4. Run `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build:full`, and `npm test`.
5. Push to `main` — GitHub Actions will automatically update `plugins/v3.0.0`.
