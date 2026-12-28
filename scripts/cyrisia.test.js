import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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
    name: 'Mushoku Tensei',
    epubs: ['Mushoku Tensei - Volume 01.epub'],
    count: 29,
    kind: 'ln',
    updated: 1797780918,
    rating: 9.5,
    views: 36416,
    week: 8500,
    favorites: 15,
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
  ['Mushoku Tensei', 0],
  ['Re:ZERO - Starting Life in Another World', 0],
  ['Lord of the Mysteries', 0],
  ['無職転生', 0],
];

const RECENT_WN_DATA = {
  ok: true,
  series: [
    {
      name: 'Evolution by Adding Points',
      content_type: 'webnovel',
      cover_volume: '00001 - Chapter 1.txt',
    },
    {
      name: 'Some Comic',
      content_type: 'comic',
      cover_volume: 'Chapter 001.cbz',
    },
  ],
};

const RECENT_LN_DATA = {
  ok: true,
  series: [
    {
      name: 'WorldEnd',
      content_type: 'ln',
      cover_volume: 'WorldEnd - Volume 01.epub',
    },
  ],
};

const SERIES_WN_HTML = `
<html>
<body>
  <section class="shead">
    <img class="sh-cover cover" src="/api/cover?series=Shadow%20Slave&amp;v=00001%20-%20Chapter%201%3A%20Nightmare%20Begins.txt" />
    <h1 class="sh-title">Shadow Slave</h1>
    <div class="sh-meta"><a class="skind skind-webnovel" href="/?type=webnovel">web novel</a><span class="sh-count">3284 chapters</span></div>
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
  <section class="shead">
    <img class="sh-cover cover" src="/api/cover?series=Mushoku%20Tensei&amp;v=Mushoku%20Tensei%20-%20Volume%2001.epub" />
    <h1 class="sh-title">Mushoku Tensei</h1>
    <div class="sh-meta"><a class="skind skind-ln" href="/?type=ln">light novel</a><span class="sh-count">2 volumes</span></div>
    <span class="sh-stat" title="views">36k</span>
  </section>
  <div class="series-meta"><p>A former NEET reincarnated in a world of magic.</p></div>
  <a href="/read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2001.epub">start reading</a>
  <a href="/read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2002.epub">latest</a>
  <div class="vol-list" id="vol-list">
    <div class="vl-wrap"><a href="/read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2001.epub" class="vl cy-go" data-idx="0" data-file="Mushoku Tensei - Volume 01.epub"><span class="vt">Mushoku Tensei - Volume 01 [Seven Seas]</span></a></div>
    <div class="vl-wrap"><a href="/read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2002.epub" class="vl cy-go" data-idx="1" data-file="Mushoku Tensei - Volume 02.epub"><span class="vt">Mushoku Tensei - Volume 02 [Seven Seas]</span></a></div>
  </div>
</body>
</html>
`;

const SERIES_MIXED_HTML = `
<html>
<body>
  <h1 class="sh-title">New Life as a Max Level Archmage</h1>
  <div class="sh-meta"><a class="skind skind-ln" href="/?type=ln">light novel</a><span class="sh-count">3 entries</span></div>
  <div class="vol-list" id="vol-list">
    <div class="vl-wrap"><a href="/read/New%20Life/Book%201.epub" class="vl"><span class="vt">New Life [Book 1]</span></a></div>
    <div class="vl-wrap"><a href="/read/New%20Life/00108%20-%20Registration.txt" class="vl"><span class="vt">175 - Registration</span></a></div>
    <div class="vl-wrap"><a href="/read/New%20Life/00109%20-%20Disciple.txt" class="vl"><span class="vt">176 - Disciple</span></a></div>
  </div>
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

function buildTestZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content, compress] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const dataBuf = compress ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = compress ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, dataBuf);
    centrals.push(central);
    offset += local.length + dataBuf.length;
  }

  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, ...centrals, eocd]);
}

function makeTestEpub() {
  return buildTestZip([
    [
      'META-INF/container.xml',
      `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/package.opf"/></rootfiles></container>`,
      false,
    ],
    [
      'OEBPS/package.opf',
      `<?xml version="1.0"?><package><manifest>
        <item id="nav" href="nav.xhtml" properties="nav"/>
        <item id="ch1" href="text/ch%201.xhtml"/>
        <item id="ch2" href="text/ch2.xhtml"/>
      </manifest><spine>
        <itemref idref="ch1"/>
        <itemref idref="ch2"/>
      </spine></package>`,
      true,
    ],
    [
      'OEBPS/text/ch 1.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><script type="text/javascript" src="../js/kobo.js"/><style type="text/css">.koboSpan{}</style></head><body><script>bad()</script><img src="../img/c1.jpg"/><p class="body-text"><span class="koboSpan" id="kobo.1.1">Hello from EPUB volume 1!</span></p></body></html>`,
      true,
    ],
    [
      'OEBPS/text/ch2.xhtml',
      `<html><body><p>Chapter 2 inside EPUB — café.</p></body></html>`,
      true,
    ],
  ]);
}

function makeResponse(body, status = 200, contentType = 'text/html') {
  const isBuf = Buffer.isBuffer(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name => (name.toLowerCase() === 'content-type' ? contentType : null),
    },
    text: async () => (isBuf ? body.toString('utf8') : body),
    arrayBuffer: async () => {
      const buf = isBuf ? body : Buffer.from(body, 'utf8');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

async function createPluginWithRoutes(routes) {
  const requests = [];
  const plugin = await loadPluginInstance(PLUGIN_PATH, {
    overrides: {
      '@libs/fetch': {
        fetchApi: async (url, init) => {
          requests.push({ url, headers: (init && init.headers) || {} });
          if (Object.prototype.hasOwnProperty.call(routes, url)) {
            const route = routes[url];
            return typeof route === 'function' ? route(init) : route;
          }
          return makeResponse('Not Found', 404);
        },
      },
    },
  });
  return { plugin, requests };
}

describe('Cyrisia plugin', () => {
  it('exposes expected metadata and filters', async () => {
    const { plugin } = await createPluginWithRoutes({});
    assert.equal(plugin.id, 'cyrisia');
    assert.equal(plugin.name, 'Cyrisia');
    assert.equal(plugin.site, 'https://cyrisia.com/');
    assert.equal(plugin.icon, 'src/en/cyrisia/icon.png');
    assert.equal(plugin.version, '1.2.0');
    assert.equal(plugin.filters.contentType.value, 'all');
    assert.equal(plugin.filters.contentType.options.length, 3);
    assert.equal(plugin.filters.sort.value, 'views');
    assert.equal(plugin.filters.sort.options.length, 7);
  });

  it('fetches latest updates for all, webnovel, and light novel filters', async () => {
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/api/account/catalog/recent?days=60&limit=18&offset=0&type=webnovel':
        makeResponse(JSON.stringify(RECENT_WN_DATA), 200, 'application/json'),
      'https://cyrisia.com/api/account/catalog/recent?days=60&limit=6&offset=0&type=ln':
        makeResponse(JSON.stringify(RECENT_LN_DATA), 200, 'application/json'),
      'https://cyrisia.com/api/account/catalog/recent?days=60&limit=24&offset=0&type=ln':
        makeResponse(JSON.stringify(RECENT_LN_DATA), 200, 'application/json'),
    });

    const allLatest = await plugin.popularNovels(1, {
      showLatestNovels: true,
      filters: { contentType: { value: 'all' }, sort: { value: 'views' } },
    });
    assert.deepEqual(
      allLatest.map(n => n.name),
      ['WorldEnd', 'Evolution by Adding Points'],
    );
    assert.equal(requests.length, 2);

    const lnLatest = await plugin.popularNovels(1, {
      showLatestNovels: true,
      filters: { contentType: { value: 'ln' }, sort: { value: 'views' } },
    });
    assert.deepEqual(
      lnLatest.map(n => n.name),
      ['WorldEnd'],
    );
    assert.equal(
      lnLatest[0].cover,
      'https://cyrisia.com/api/cover?series=WorldEnd&v=WorldEnd%20-%20Volume%2001.epub',
    );
  });

  it('lists web novels and light novels together, filters by Type, sorts, and caches', async () => {
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/api/bookshelf': makeResponse(
        JSON.stringify(BOOKSHELF_DATA),
        200,
        'application/json',
      ),
    });

    const allByViews = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { contentType: { value: 'all' }, sort: { value: 'views' } },
    });
    assert.deepEqual(
      allByViews.map(n => n.name),
      [
        'Shadow Slave',
        'Overgeared (Web Novel)',
        'Mushoku Tensei',
        'Re:ZERO - Web Novel',
      ],
    );

    const lnOnly = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { contentType: { value: 'ln' }, sort: { value: 'views' } },
    });
    assert.deepEqual(
      lnOnly.map(n => n.name),
      ['Mushoku Tensei'],
    );
    assert.equal(
      lnOnly[0].cover,
      'https://cyrisia.com/api/cover?series=Mushoku%20Tensei&v=Mushoku%20Tensei%20-%20Volume%2001.epub',
    );

    const wnByRating = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        contentType: { value: 'webnovel' },
        sort: { value: 'rating' },
      },
    });
    assert.equal(wnByRating[0].name, 'Re:ZERO - Web Novel');
    assert.ok(!wnByRating.some(n => n.name === 'Mushoku Tensei'));

    // Cached across all three calls
    assert.equal(requests.length, 1);
  });

  it('uses compact /api/titles for standalone search and finds LNs and WNs', async () => {
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/api/titles': makeResponse(
        JSON.stringify(TITLES_DATA),
        200,
        'application/json',
      ),
    });

    assert.deepEqual(await plugin.searchNovels('   ', 1), []);
    assert.equal(requests.length, 0);

    const reZero = await plugin.searchNovels('re zero', 1);
    assert.deepEqual(
      reZero.map(n => n.name),
      ['Re:ZERO - Starting Life in Another World'],
    );

    const mushoku = await plugin.searchNovels('mushoku', 1);
    assert.deepEqual(
      mushoku.map(n => n.name),
      ['Mushoku Tensei'],
    );

    const overgeared = await plugin.searchNovels('overgeared', 1);
    assert.deepEqual(
      overgeared.map(n => n.name),
      ['Overgeared (Web Novel)'],
    );

    const tokenHits = await plugin.searchNovels('mysteries lord', 1);
    assert.deepEqual(
      tokenHits.map(n => n.name),
      ['Lord of the Mysteries'],
    );

    const cjk = await plugin.searchNovels('無職', 1);
    assert.deepEqual(
      cjk.map(n => n.name),
      ['無職転生'],
    );

    assert.deepEqual(
      requests.map(r => r.url),
      ['https://cyrisia.com/api/titles'],
    );
  });

  it('reuses cached bookshelf index with covers for both WN and LN', async () => {
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/api/bookshelf': makeResponse(
        JSON.stringify(BOOKSHELF_DATA),
        200,
        'application/json',
      ),
    });

    await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { contentType: { value: 'all' }, sort: { value: 'views' } },
    });
    const hits = await plugin.searchNovels('mushoku', 1);
    assert.equal(hits[0].name, 'Mushoku Tensei');
    assert.ok(hits[0].cover && hits[0].cover.includes('Volume%2001.epub'));
    assert.deepEqual(
      requests.map(r => r.url),
      ['https://cyrisia.com/api/bookshelf'],
    );
  });

  it('parses web novel metadata and #ch-data chapters', async () => {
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
      { label: 'Type', value: 'web novel' },
      { label: 'Entries', value: '3284 chapters' },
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

  it('parses multi-EPUB light novel and mixed EPUB+TXT series without duplicates', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/series/Mushoku%20Tensei':
        makeResponse(SERIES_EPUB_HTML),
      'https://cyrisia.com/series/New%20Life%20as%20a%20Max%20Level%20Archmage':
        makeResponse(SERIES_MIXED_HTML),
    });

    const ln = await plugin.parseNovel('series/Mushoku%20Tensei');
    assert.equal(ln.name, 'Mushoku Tensei');
    assert.deepEqual(ln.chapters, [
      {
        name: 'Mushoku Tensei - Volume 01 [Seven Seas]',
        path: 'read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2001.epub',
        chapterNumber: 1,
      },
      {
        name: 'Mushoku Tensei - Volume 02 [Seven Seas]',
        path: 'read/Mushoku%20Tensei/Mushoku%20Tensei%20-%20Volume%2002.epub',
        chapterNumber: 2,
      },
    ]);

    const mixed = await plugin.parseNovel(
      'series/New%20Life%20as%20a%20Max%20Level%20Archmage',
    );
    assert.deepEqual(
      mixed.chapters.map(c => c.path),
      [
        'read/New%20Life/Book%201.epub',
        'read/New%20Life/00108%20-%20Registration.txt',
        'read/New%20Life/00109%20-%20Disciple.txt',
      ],
    );
  });

  it('rejects comic series and comic chapters with clear messages', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/series/Overgeared%20(Comic)':
        makeResponse(SERIES_COMIC_HTML),
    });

    await assert.rejects(
      () => plugin.parseNovel('series/Overgeared%20(Comic)'),
      /comics.*not supported/i,
    );
    await assert.rejects(
      () => plugin.parseChapter('read/Overgeared%20(Comic)/Chapter%20001.cbz'),
      /comics.*not supported/i,
    );
  });

  it('parses web novel chapter HTML from article#ch-text and strips scripts/ads', async () => {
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

  it('extracts DEFLATE-compressed EPUB chapters using same-origin Referer', async () => {
    const epubBuf = makeTestEpub();
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/bibi-bookshelf/Mushoku%20Tensei/Volume%2001.epub':
        init => {
          assert.equal(
            init && init.headers && init.headers.Referer,
            'https://cyrisia.com/read/Mushoku%20Tensei/Volume%2001.epub',
          );
          return makeResponse(epubBuf, 200, 'application/epub+zip');
        },
    });

    const html = await plugin.parseChapter(
      'read/Mushoku%20Tensei/Volume%2001.epub',
    );
    assert.ok(html.includes('<p>Hello from EPUB volume 1!</p>'));
    assert.ok(html.includes('Chapter 2 inside EPUB — café.'));
    assert.ok(html.includes('<hr />'));
    assert.ok(!html.includes('koboSpan'));
    assert.ok(!html.includes('body-text'));
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('<img'));
    assert.equal(requests.length, 1);
  });

  it('extracts large EPUBs via HTTP 206 Range requests without downloading images', async () => {
    const bigImage = Buffer.alloc(2.4 * 1024 * 1024, 0x42).toString('latin1');
    const epubBuf = buildTestZip([
      [
        'META-INF/container.xml',
        `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/package.opf"/></rootfiles></container>`,
        false,
      ],
      [
        'OEBPS/package.opf',
        `<?xml version="1.0"?><package><manifest><item id="ch1" href="text/ch1.xhtml"/><item id="img1" href="img/big.bin"/></manifest><spine><itemref idref="ch1"/></spine></package>`,
        true,
      ],
      ['OEBPS/img/big.bin', bigImage, false],
      [
        'OEBPS/text/ch1.xhtml',
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><script src="../js/kobo.js"/></head><body><p><span class="koboSpan">Range loaded cleanly!</span></p></body></html>`,
        true,
      ],
    ]);

    let bytesSent = 0;
    const { plugin, requests } = await createPluginWithRoutes({
      'https://cyrisia.com/bibi-bookshelf/Big/Vol1.epub': init => {
        const range = init && init.headers && init.headers.Range;
        if (!range) {
          bytesSent += epubBuf.length;
          return makeResponse(epubBuf, 200, 'application/epub+zip');
        }
        const total = epubBuf.length;
        let start;
        let end;
        const suffix = range.match(/^bytes=-(\d+)$/);
        const span = range.match(/^bytes=(\d+)-(\d+)$/);
        if (suffix) {
          start = Math.max(0, total - parseInt(suffix[1], 10));
          end = total - 1;
        } else if (span) {
          start = parseInt(span[1], 10);
          end = Math.min(total - 1, parseInt(span[2], 10));
        } else {
          return makeResponse('Bad Range', 416);
        }
        const slice = epubBuf.subarray(start, end + 1);
        bytesSent += slice.length;
        return {
          ok: true,
          status: 206,
          headers: {
            get: name => {
              const lower = name.toLowerCase();
              if (lower === 'content-type') return 'application/epub+zip';
              if (lower === 'content-range') {
                return `bytes ${start}-${end}/${total}`;
              }
              if (lower === 'content-length') return String(slice.length);
              return null;
            },
          },
          text: async () => slice.toString('utf8'),
          arrayBuffer: async () =>
            slice.buffer.slice(
              slice.byteOffset,
              slice.byteOffset + slice.byteLength,
            ),
        };
      },
    });

    const html = await plugin.parseChapter('read/Big/Vol1.epub');
    assert.ok(html.includes('<p>Range loaded cleanly!</p>'));
    assert.ok(!html.includes('koboSpan'));
    assert.ok(requests.length >= 2);
    assert.ok(
      bytesSent < 200 * 1024,
      `Expected Range reader to skip 2.4 MB image, sent ${bytesSent} bytes`,
    );
  });

  it('falls back to blob/FileReader when arrayBuffer is unavailable and detects truncated bodies', async () => {
    const epubBuf = makeTestEpub();
    const origFileReader = globalThis.FileReader;
    globalThis.FileReader = class MockFileReader {
      readAsDataURL(blob) {
        queueMicrotask(() => {
          this.result = `data:application/epub+zip;base64,${blob.toString('base64')}`;
          if (this.onloadend) this.onloadend();
        });
      }
    };
    try {
      const { plugin } = await createPluginWithRoutes({
        'https://cyrisia.com/bibi-bookshelf/OldRN/Vol1.epub': {
          ok: true,
          status: 200,
          headers: {
            get: name =>
              name.toLowerCase() === 'content-type'
                ? 'application/epub+zip'
                : null,
          },
          blob: async () => epubBuf,
        },
        'https://cyrisia.com/bibi-bookshelf/Trunc/Vol1.epub': {
          ok: true,
          status: 200,
          headers: {
            get: name => {
              const lower = name.toLowerCase();
              if (lower === 'content-type') return 'application/epub+zip';
              if (lower === 'content-length') return '999999';
              return null;
            },
          },
          arrayBuffer: async () => {
            const small = Buffer.from('PK\x03\x04short');
            return small.buffer.slice(
              small.byteOffset,
              small.byteOffset + small.byteLength,
            );
          },
        },
      });

      const html = await plugin.parseChapter('read/OldRN/Vol1.epub');
      assert.ok(html.includes('Hello from EPUB volume 1!'));

      await assert.rejects(
        () => plugin.parseChapter('read/Trunc/Vol1.epub'),
        /Incomplete EPUB download/i,
      );
    } finally {
      globalThis.FileReader = origFileReader;
    }
  });

  it('falls back to book-path meta on 404 and surfaces HTTP 403 JSON errors', async () => {
    const epubBuf = makeTestEpub();
    const { plugin } = await createPluginWithRoutes({
      'https://cyrisia.com/bibi-bookshelf/Test/Vol1.epub': makeResponse(
        'Not Found',
        404,
      ),
      'https://cyrisia.com/read/Test/Vol1.epub': makeResponse(
        `<html><head><meta name="book-path" content="/bibi-bookshelf/Alt/Vol1.epub?v=123"></head></html>`,
      ),
      'https://cyrisia.com/bibi-bookshelf/Alt/Vol1.epub?v=123': makeResponse(
        epubBuf,
        200,
        'application/epub+zip',
      ),
      'https://cyrisia.com/bibi-bookshelf/Gated/Vol1.epub': makeResponse(
        JSON.stringify({ ok: false, error: 'auth_required' }),
        403,
        'application/json',
      ),
    });

    const html = await plugin.parseChapter('read/Test/Vol1.epub');
    assert.ok(html.includes('Hello from EPUB volume 1!'));

    await assert.rejects(
      () => plugin.parseChapter('read/Gated/Vol1.epub'),
      /HTTP 403: auth_required/i,
    );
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
    assert.equal(
      plugin.resolveUrl('read/Mushoku%20Tensei/Volume%2001.epub'),
      'https://cyrisia.com/read/Mushoku%20Tensei/Volume%2001.epub',
    );
  });

  it('compiles to ES5/CommonJS bundle under .js/plugins/english/cyrisia.js', () => {
    assert.ok(fs.existsSync(COMPILED_PLUGIN_PATH));
    const code = fs.readFileSync(COMPILED_PLUGIN_PATH, 'utf8');
    assert.ok(code.includes('cyrisia'));
    assert.ok(code.includes('1.2.0'));
    assert.ok(code.includes('api/titles'));
    assert.ok(code.includes('bibi-bookshelf'));
    assert.ok(code.includes('contentType'));
    assert.ok(code.includes('content-range'));
    assert.ok(code.includes('@libs/fetch'));
    assert.ok(code.includes('cheerio'));
    assert.ok(code.includes('@libs/filterInputs'));
  });
});
