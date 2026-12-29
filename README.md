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
| **NovelUp+** (`novelup`) | 日本語 (Japanese) | https://novelup.plus/ | `1.1.0` | Genre / Category (20), Period (5), Tag Search (text), Popular Tag (17) | Supports rankings, latest novels, story search, tag search (via **Search by Tag** / **Popular Tag** filters or `#tag` / `tag:tag` in the search bar), paginated TOC (100 eps/page), flat top-level `<p>` paragraphs (handles raw newlines via direct DOM text-node walking for LNReader & Tadami/Jsoup compatibility, `<br>`, CRLF, entity/Unicode breaks, multiline `<span>`, Japanese indent), furigana (`<ruby>`), illustrations, foreword/afterword. Detects AWS WAF challenges and prompts to open in WebView. |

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
