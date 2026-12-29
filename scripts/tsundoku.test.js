import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/english/tsundoku.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/english/tsundoku.js',
);

const MOCK_GETTING_STARTED = `
<!DOCTYPE html>
<html>
<head>
  <meta property="og:title" content="Getting started">
  <meta property="og:description" content="Essential information to help you get set up with Tsundoku.">
  <meta property="og:image" content="https://tsundoku-otaku.github.io/docs/guides/getting-started/__og_image__/og.png">
</head>
<body>
  <aside class="VPSidebar">
    <div class="VPSidebarItem is-link">
      <a class="VPLink" href="/docs/guides/getting-started"><p class="text">Getting started</p></a>
    </div>
    <div class="VPSidebarItem is-link">
      <a class="VPLink" href="/docs/faq/general"><p class="text">General FAQ</p></a>
    </div>
    <div class="VPSidebarItem is-link">
      <a class="VPLink" href="/docs/faq/general"><p class="text">General FAQ</p></a>
    </div>
    <div class="VPSidebarItem is-link">
      <a class="VPLink" href="/docs/faq/browse/extensions"><p class="text">Extensions</p></a>
    </div>
  </aside>
  <main class="main">
    <div class="vp-doc">
      <h1>Getting started <a class="header-anchor" href="#getting-started">#</a></h1>
      <p>Welcome! See <a href="/docs/faq/general">General FAQ</a>.</p>
      <img class="avatar" src="/images/avatar.png" alt="avatar" />
      <script>window.__BAD__ = true;</script>
    </div>
    <p class="VPLastUpdated">Last updated: <time datetime="2026-02-23T01:30:37.000Z"></time></p>
  </main>
</body>
</html>
`;

async function createPlugin(response, targetPath = PLUGIN_PATH) {
  return await loadPluginInstance(targetPath, {
    overrides: {
      '@libs/fetch': {
        fetchApi: async () =>
          response ||
          new Response(MOCK_GETTING_STARTED, {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      },
    },
  });
}

describe('Tsundoku Docs plugin', () => {
  it('exposes expected metadata', async () => {
    const plugin = await createPlugin();
    assert.equal(plugin.id, 'tsundoku');
    assert.equal(plugin.name, 'Tsundoku Docs');
    assert.equal(plugin.icon, 'src/en/tsundoku/icon.png');
    assert.equal(plugin.site, 'https://tsundoku-otaku.github.io/');
    assert.equal(plugin.version, '1.0.0');
  });

  it('lists deduplicated sidebar items on page 1 and empty on page 2', async () => {
    const plugin = await createPlugin();
    const page1 = await plugin.popularNovels(1);
    assert.equal(page1.length, 3);
    assert.equal(page1[0].name, 'Getting started');
    assert.equal(page1[0].path, '/docs/guides/getting-started');
    assert.equal(page1[1].name, 'General FAQ');
    assert.equal(page1[2].name, 'Extensions');

    const page2 = await plugin.popularNovels(2);
    assert.deepEqual(page2, []);
  });

  it('searches sidebar docs case-insensitively', async () => {
    const plugin = await createPlugin();
    const found = await plugin.searchNovels('browse ext', 1);
    assert.equal(found.length, 1);
    assert.equal(found[0].name, 'Extensions');
  });

  it('parses og metadata, last updated timestamp, and cleaned chapter HTML', async () => {
    const plugin = await createPlugin();
    const novel = await plugin.parseNovel('/docs/guides/getting-started');
    assert.equal(novel.name, 'Getting started');
    assert.equal(
      novel.summary,
      'Essential information to help you get set up with Tsundoku.',
    );
    assert.equal(
      novel.cover,
      'https://tsundoku-otaku.github.io/docs/guides/getting-started/__og_image__/og.png',
    );
    assert.equal(novel.chapters.length, 1);
    assert.equal(novel.chapters[0].releaseTime, '2026-02-23T01:30:37.000Z');

    const html = await plugin.parseChapter('/docs/guides/getting-started');
    assert.match(html, /img\.avatar\{height:100px;\}/);
    assert.match(
      html,
      /href="https:\/\/tsundoku-otaku\.github\.io\/docs\/faq\/general"/,
    );
    assert.match(
      html,
      /src="https:\/\/tsundoku-otaku\.github\.io\/images\/avatar\.png"/,
    );
    assert.ok(!html.includes('__BAD__'));
    assert.ok(!html.includes('header-anchor'));
  });

  it('handles HTTP errors, resolves URLs, and compiles standalone', async () => {
    const plugin = await createPlugin(
      new Response('Not Found', { status: 404 }),
    );
    await assert.rejects(() => plugin.popularNovels(1), /HTTP 404/);
    assert.equal(
      plugin.resolveUrl('/docs/faq/general'),
      'https://tsundoku-otaku.github.io/docs/faq/general',
    );
    if (fs.existsSync(COMPILED_PLUGIN_PATH)) {
      const compiled = await createPlugin(undefined, COMPILED_PLUGIN_PATH);
      assert.equal(compiled.id, 'tsundoku');
    }
  });
});
