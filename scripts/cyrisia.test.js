import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/english/cyrisia.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/english/cyrisia.js',
);

const BOOKSHELF_DATA = [
  {
    name: 'Shadow Slave',
    epubs: ['00001 - Chapter 1: Nightmare Begins.txt'],
    count: 3284,
    kind: 'webnovel',
    updated: 1798253537,
    rating: 9.3,
    views: 93609,
    week: 8894,
    favorites: 6,
  },
  {
    name: 'Overgeared (Web Novel)',
    epubs: ['00001 - Chapter 1.txt'],
    count: 2060,
    kind: 'webnovel',
    updated: 1791257077,
    views: 45618,
    week: 7724,
    favorites: 3,
  },
  {
    name: 'Re:ZERO - Web Novel',
    epubs: ['00001 - Prologue.txt'],
    count: 500,
    kind: 'webnovel',
    updated: 1795000000,
    rating: 9.8,
    views: 12000,
    week: 9999,
    favorites: 20,
  },
  {
    name: 'Mushoku Tensei',
    epubs: ['Mushoku Tensei - Volume 01.epub'],
    count: 29,
    kind: 'ln',
    updated: 1797780918,
    views: 36416,
  },
  {
    name: 'Overgeared (Comic)',
    epubs: ['Chapter 000.cbz'],
    count: 357,
    kind: 'comic',
    updated: 1797607430,
    views: 6029,
  },
];

const TITLES_DATA = [
  ['Shadow Slave', 0],
  ['Overgeared (Web Novel)', 0],
  ['Overgeared (Comic)', 0],
  ['Re:ZERO - Starting Life in Another World', 0],
  ['Lord of the Mysteries', 0],
  ['無職転生', 0],
  ['Reborn at Boot Camp: General, Don’t Mess Around!', 0],
];

const RECENT_DATA = {
  ok: true,
  series: [
    {
      name: 'Evolution by Adding Points',
      content_type: 'webnovel',
      cover_volume: '00001 - Chapter 1: Striving Until Almost 30.txt',
    },
    {
      name: 'Some Comic',
      content_type: 'comic',
      cover_volume: 'Chapter 001.cbz',
    },
  ],
};

const SERIES_WN_HTML = `
<html>
<body>
  <section class="shead">
    <img class="sh-cover cover" src="/api/cover?series=Shadow%20Slave&amp;v=00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt" />
    <h1 class="sh-title">Shadow Slave</h1>
    <span class="sh-count">3284 chapters</span>
    <span class="sh-upd">updated <time datetime="2026-12-26">Dec 26, 2026</time></span>
    <span class="sh-rate-val"><b>9.3</b> <span class="sh-n">(3)</span></span>
    <span class="sh-stat" title="views">93k</span>
  </section>
  <div class="series-meta">
    <h3>Series Info</h3>
    <div class="synopsis-wrap"><p class="synopsis-trunc">Growing up in poverty, Sunny never expected anything good from life.</p></div>
    <div class="meta-chips">
      <span class="meta-chip">Fantasy</span>
      <span class="meta-chip">Action</span>
      <span class="meta-chip">Fantasy</span>
    </div>
  </div>
  <script id="ch-data" type="application/json">{"series":"Shadow Slave","rows":[["00001 - Chapter 1: Nightmare Begins.txt","Chapter 1: Nightmare Begins","Feb 22, 2023"],["00002 - Chapter 2: Slave Caravan.txt","Chapter 2: Slave Caravan","Feb 23, 2023"]]}</script>
</body>
</html>
`;

const SERIES_EPUB_HTML = `
<html>
<body>
  <h1 class="sh-title">Mushoku Tensei</h1>
  <a href="/read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2001.epub">Vol 1</a>
</body>
</html>
`;

const SERIES_COMIC_HTML = `
<html>
<body>
  <h1 class="sh-title">Overgeared (Comic)</h1>
  <a class="skind skind-comic" href="/?type=comic">comic</a>
</body>
</html>
`;

const CHAPTER_HTML = `
<html>
<body>
  <article class="ch-text" id="ch-text">
    <p>First paragraph.</p>
    <p>Second paragraph.</p>
    <script>alert(1)</script>
    <div class="cy-slot">ad</div>
  </article>
</body>
</html>
`;

function makeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => body,
  };
}

async function createPluginWithRoutes(routes) {
  const requestedUrls = [];
  const plugin = await loadPluginInstance(PLUGIN_PATH, {
    overrides: {
      '@libs/fetch': {
        fetchApi: async url => {
          requestedUrls.push(url);
          if (Object.prototype.hasOwnProperty.call(routes, url)) {
            return routes[url];
          }
          return makeResponse('Not Found', 404);
        },
      },
    },
  });
  return { plugin, requestedUrls };
}

describe('Cyrisia plugin', () => {
  it('exposes expected metadata and sort filters', async () => {
    const { plugin } = await createPluginWithRoutes({});
    assert.equal(plugin.id, 'cyrisia');
    assert.equal(plugin.name, 'Cyrisia');
    assert.equal(plugin.site, 'https://cyrisia.com/');
    assert.equal(plugin.icon, 'src/en/cyrisia/icon.png');
    assert.equal(plugin.version, '1.0.1');
    assert.equal(plugin.filters.sort.value, 'views');
    assert.equal(plugin.filters.sort.options.length, 7);
  });

  it('fetches latest web novels from the lightweight recent API', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://cyrisia.com/api/account/catalog/recent?days=60&limit=24&offset=0&type=webnovel':
        makeResponse(JSON.stringify(RECENT_DATA)),
    });

    const novels = await plugin.popularNovels(1, {
      showLatestNovels: true,
      filters: { sort: { value: 'views' } },
    });
    assert.deepEqual(novels, [
      {
        name: 'Evolution by Adding Points',
        path: 'series/Evolution%20by%20Adding%20Points',
        cover:
          'https://cyrisia.com/api/cover?series=Evolution%20by%20Adding%20Points&v=00001%20-%20Chapter%201%3A%20Striving%20Until%20Almost%2030.txt',
      },
    ]);
    assert.equal(requestedUrls.length, 1);
  });

  it('filters bookshelf to webnovels, sorts correctly, and caches across calls', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://cyrisia.com/api/bookshelf': makeResponse(
        JSON.stringify(BOOKSHELF_DATA),
      ),
    });

    const byViews = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { sort: { value: 'views' } },
    });
    assert.deepEqual(
      byViews.map(n => n.name),
      ['Shadow Slave', 'Overgeared (Web Novel)', 'Re:ZERO - Web Novel'],
    );
    assert.equal(
      byViews[0].cover,
      'https://cyrisia.com/api/cover?series=Shadow%20Slave&v=00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt',
    );

    const byRating = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { sort: { value: 'rating' } },
    });
    assert.equal(byRating[0].name, 'Re:ZERO - Web Novel');

    const byWeek = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { sort: { value: 'week' } },
    });
    assert.equal(byWeek[0].name, 'Re:ZERO - Web Novel');

    // Should hit the cache instead of re-downloading /api/bookshelf
    assert.equal(requestedUrls.length, 1);
  });

  it('uses compact /api/titles for standalone search, supports folded, token, CJK, and skips comics/blanks', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://cyrisia.com/api/titles': makeResponse(
        JSON.stringify(TITLES_DATA),
      ),
    });

    assert.deepEqual(await plugin.searchNovels('   ', 1), []);
    assert.equal(requestedUrls.length, 0);

    // Folded match across punctuation
    const reZero = await plugin.searchNovels('re zero', 1);
    assert.deepEqual(
      reZero.map(n => n.name),
      ['Re:ZERO - Starting Life in Another World'],
    );

    // Suffix-stripped exact match skips "(Comic)"
    const overgeared = await plugin.searchNovels('overgeared', 1);
    assert.deepEqual(
      overgeared.map(n => n.name),
      ['Overgeared (Web Novel)'],
    );

    // Multi-word out-of-order token match
    const tokenHits = await plugin.searchNovels('mysteries lord', 1);
    assert.deepEqual(
      tokenHits.map(n => n.name),
      ['Lord of the Mysteries'],
    );

    // CJK title search
    const cjk = await plugin.searchNovels('無職', 1);
    assert.deepEqual(
      cjk.map(n => n.name),
      ['無職転生'],
    );

    // Only /api/titles was fetched once across all 4 searches
    assert.deepEqual(requestedUrls, ['https://cyrisia.com/api/titles']);
  });

  it('reuses cached bookshelf index with covers when already loaded', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://cyrisia.com/api/bookshelf': makeResponse(
        JSON.stringify(BOOKSHELF_DATA),
      ),
    });

    await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { sort: { value: 'views' } },
    });
    const hits = await plugin.searchNovels('shadow', 1);
    assert.equal(hits[0].name, 'Shadow Slave');
    assert.ok(
      hits[0].cover && hits[0].cover.includes('Nightmare%20Begins.txt'),
    );
    assert.deepEqual(requestedUrls, ['https://cyrisia.com/api/bookshelf']);
  });

  it('parses series metadata and #ch-data webnovel chapters', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/series/Shadow%20Slave': makeResponse(SERIES_WN_HTML),
    });

    const novel = await plugin.parseNovel('/series/Shadow%20Slave/');
    assert.equal(novel.path, 'series/Shadow%20Slave');
    assert.equal(novel.name, 'Shadow Slave');
    assert.equal(
      novel.cover,
      'https://cyrisia.com/api/cover?series=Shadow%20Slave&v=00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt',
    );
    assert.equal(novel.genres, 'Fantasy, Action');
    assert.equal(novel.rating, 4.65);
    assert.equal(novel.ratingCount, 3);
    assert.equal(
      novel.summary,
      'Growing up in poverty, Sunny never expected anything good from life.',
    );
    assert.deepEqual(novel.info, [
      { label: 'Chapters', value: '3284 chapters' },
      { label: 'Last Updated', value: 'Dec 26, 2026' },
      { label: 'Views', value: '93k' },
    ]);
    assert.deepEqual(novel.chapters, [
      {
        name: 'Chapter 1: Nightmare Begins',
        path: 'read/Shadow%20Slave/00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt',
        releaseTime: '2023-02-22',
        chapterNumber: 1,
      },
      {
        name: 'Chapter 2: Slave Caravan',
        path: 'read/Shadow%20Slave/00002%20-%20Chapter%202%3A%20Slave%20Caravan.txt',
        releaseTime: '2023-02-23',
        chapterNumber: 2,
      },
    ]);
  });

  it('rejects unsupported EPUB light novels and comic pages with clear messages', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/series/Mushoku%20Tensei':
        makeResponse(SERIES_EPUB_HTML),
      'https://cyrisia.com/series/Overgeared%20(Comic)':
        makeResponse(SERIES_COMIC_HTML),
    });

    await assert.rejects(
      () => plugin.parseNovel('series/Mushoku%20Tensei'),
      /EPUB.*not supported/i,
    );
    await assert.rejects(
      () => plugin.parseNovel('series/Overgeared%20(Comic)'),
      /comics.*not supported/i,
    );
  });

  it('parses chapter HTML from article#ch-text and strips scripts/ads', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/read/Shadow%20Slave/00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt':
        makeResponse(CHAPTER_HTML),
    });

    const html = await plugin.parseChapter(
      'read/Shadow%20Slave/00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt',
    );
    assert.ok(html.includes('<p>First paragraph.</p>'));
    assert.ok(html.includes('<p>Second paragraph.</p>'));
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('cy-slot'));
  });

  it('normalizes paths without double-encoding in resolveUrl', async () => {
    const { plugin } = await createPluginWithRoutes({});

    assert.equal(
      plugin.resolveUrl('/series/Shadow%20Slave/'),
      'https://cyrisia.com/series/Shadow%20Slave',
    );
    assert.equal(
      plugin.resolveUrl('https://cyrisia.com/series/Shadow Slave'),
      'https://cyrisia.com/series/Shadow%20Slave',
    );
  });

  it('compiles to ES5/CommonJS bundle under .js/plugins/english/cyrisia.js', () => {
    assert.ok(fs.existsSync(COMPILED_PLUGIN_PATH));
    const code = fs.readFileSync(COMPILED_PLUGIN_PATH, 'utf8');
    assert.ok(code.includes('cyrisia'));
    assert.ok(code.includes('1.0.1'));
    assert.ok(code.includes('api/titles'));
    assert.ok(code.includes('@libs/fetch'));
    assert.ok(code.includes('cheerio'));
    assert.ok(code.includes('@libs/filterInputs'));
    assert.ok(code.includes('@libs/novelStatus'));
  });
});
