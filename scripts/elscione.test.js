import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/multi/elscione.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/multi/elscione.js',
);

function buildTestZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content, deflate = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const dataBuf = deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = deflate ? 8 : 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildSampleEpub() {
  return buildTestZip([
    {
      name: 'mimetype',
      content: 'application/epub+zip',
      deflate: false,
    },
    {
      name: 'META-INF/container.xml',
      content: `<?xml version="1.0"?>
        <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
          <rootfiles>
            <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
          </rootfiles>
        </container>`,
    },
    {
      name: 'OEBPS/content.opf',
      content: `<?xml version="1.0" encoding="utf-8"?>
        <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
          <manifest>
            <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
            <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
            <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine>
            <itemref idref="c1"/>
            <itemref idref="c2"/>
          </spine>
        </package>`,
    },
    {
      name: 'OEBPS/nav.xhtml',
      content: '<html><body><nav>TOC</nav></body></html>',
    },
    {
      name: 'OEBPS/text/ch1.xhtml',
      content:
        '<html><body><h1>Chapter 1</h1><p>Hello Elscione!</p><img src="img.png"/><script>bad()</script></body></html>',
    },
    {
      name: 'OEBPS/text/ch2.xhtml',
      content:
        '<html><body><h1>Chapter 2</h1><p>Second section text.</p></body></html>',
    },
  ]);
}

function makeResponse(body, status = 200, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name => headers[name.toLowerCase()] ?? null,
    },
    text: async () => (isBuf ? body.toString('utf8') : String(body)),
    arrayBuffer: async () =>
      isBuf
        ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
        : Buffer.from(String(body)).buffer,
  };
}

async function createPlugin(handler) {
  const plugin = await loadPluginInstance(PLUGIN_PATH, {
    overrides: {
      '@libs/fetch': {
        fetchApi: handler,
      },
    },
  });
  return plugin;
}

describe('Elscione multi-language plugin', () => {
  it('exposes expected metadata and multi-language collection filters', async () => {
    const plugin = await createPlugin(async () => makeResponse(''));
    assert.equal(plugin.id, 'elscione');
    assert.equal(plugin.name, 'Elscione');
    assert.equal(plugin.site, 'https://server.elsci.one/');
    assert.equal(plugin.icon, 'src/multi/elscione/icon.png');
    assert.equal(plugin.version, '1.0.0');
    assert.ok(plugin.filters.collection.options.length >= 5);
  });

  it('lists series folders via h5ai JSON API and caches results', async () => {
    let calls = 0;
    const plugin = await createPlugin(async (url, init) => {
      calls += 1;
      assert.equal(url, 'https://server.elsci.one/');
      assert.equal(init.method, 'POST');
      const req = JSON.parse(init.body);
      assert.equal(req.action, 'get');
      return makeResponse(
        JSON.stringify({
          items: [
            { href: '/Officially%20Translated%20Light%20Novels/' },
            { href: '/Officially%20Translated%20Light%20Novels/Overlord/' },
            { href: '/Officially%20Translated%20Light%20Novels/86/' },
            {
              href: '/Officially%20Translated%20Light%20Novels/Overlord/Vol%201.epub',
            },
            { href: '/Officially%20Translated%20Light%20Novels/notes.pdf' },
          ],
        }),
      );
    });

    const first = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Officially%20Translated%20Light%20Novels/' },
      },
    });
    assert.deepEqual(first, [
      {
        name: '86',
        path: 'Officially%20Translated%20Light%20Novels/86/',
      },
      {
        name: 'Overlord',
        path: 'Officially%20Translated%20Light%20Novels/Overlord/',
      },
    ]);

    const second = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Officially%20Translated%20Light%20Novels/' },
      },
    });
    assert.equal(second.length, 2);
    assert.equal(calls, 1);
  });

  it('falls back to HTML directory parsing when JSON API returns HTML', async () => {
    const html = `
      <div id="items">
        <div class="item folder"><a href="/Books/Dune/">Dune</a></div>
        <div class="item file"><a href="/Books/Standalone%20Book.epub">Standalone Book.epub</a></div>
        <div class="item file"><a href="/Books/Ignore.cbz">Ignore.cbz</a></div>
        <div class="item folder"><a href="/../escape/">Parent</a></div>
      </div>
    `;
    const plugin = await createPlugin(async (url, init) => {
      if (init?.method === 'POST') return makeResponse('<html>fallback</html>');
      return makeResponse(html);
    });

    const results = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: { collection: { value: '/Books/' } },
    });
    assert.deepEqual(results, [
      { name: 'Dune', path: 'Books/Dune/' },
      { name: 'Standalone Book', path: 'Books/Standalone%20Book.epub' },
    ]);
  });

  it('searches across collections and ranks exact/prefix matches first', async () => {
    const plugin = await createPlugin(async (url, init) => {
      const req = init?.body ? JSON.parse(init.body) : null;
      const href = req?.items?.href || '';
      if (href === '/Officially%20Translated%20Light%20Novels/') {
        return makeResponse(
          JSON.stringify({
            items: [
              {
                href: '/Officially%20Translated%20Light%20Novels/The%20Overlord%20Guide/',
              },
              {
                href: '/Officially%20Translated%20Light%20Novels/Overlord/',
              },
            ],
          }),
        );
      }
      if (
        href ===
        '/%E3%83%A9%E3%82%A4%E3%83%88%E3%83%8E%E3%83%99%E3%83%AB%20-%20Officially%20Untranslated%20Light%20Novels/'
      ) {
        return makeResponse(
          JSON.stringify({
            items: [
              {
                href: '/%E3%83%A9%E3%82%A4%E3%83%88%E3%83%8E%E3%83%99%E3%83%AB%20-%20Officially%20Untranslated%20Light%20Novels/Overlord%20JP/',
              },
            ],
          }),
        );
      }
      return makeResponse(JSON.stringify({ items: [] }));
    });

    assert.deepEqual(await plugin.searchNovels('  ', 1), []);
    const hits = await plugin.searchNovels('overlord', 1);
    assert.deepEqual(
      hits.map(n => n.name),
      ['Overlord', 'Overlord JP', 'The Overlord Guide'],
    );
  });

  it('recursively collects and naturally sorts EPUB volumes in parseNovel', async () => {
    const plugin = await createPlugin(async (url, init) => {
      const href = JSON.parse(init.body).items.href;
      if (href === '/Officially%20Translated%20Light%20Novels/Overlord/') {
        return makeResponse(
          JSON.stringify({
            items: [
              {
                href: '/Officially%20Translated%20Light%20Novels/Overlord/Volume%2010.epub',
              },
              {
                href: '/Officially%20Translated%20Light%20Novels/Overlord/Volume%202.epub',
              },
              {
                href: '/Officially%20Translated%20Light%20Novels/Overlord/Extras/',
              },
            ],
          }),
        );
      }
      return makeResponse(
        JSON.stringify({
          items: [
            {
              href: '/Officially%20Translated%20Light%20Novels/Overlord/Extras/Volume%201.epub',
            },
          ],
        }),
      );
    });

    const novel = await plugin.parseNovel(
      'Officially%20Translated%20Light%20Novels/Overlord/',
    );
    assert.equal(novel.name, 'Overlord');
    assert.deepEqual(
      novel.chapters.map(c => c.name),
      ['Volume 1', 'Volume 2', 'Volume 10'],
    );
  });

  it('reports clear error when folder only has PDF/CBZ/CBR files', async () => {
    const plugin = await createPlugin(async () =>
      makeResponse(
        JSON.stringify({
          items: [{ href: '/Books/NHK/book.pdf' }],
        }),
      ),
    );

    await assert.rejects(
      () => plugin.parseNovel('Books/NHK/'),
      /only PDF\/CBZ\/CBR.*EPUB/i,
    );
  });

  it('extracts and cleans real DEFLATE-compressed EPUB chapters in parseChapter', async () => {
    const epubBuffer = buildSampleEpub();
    const plugin = await createPlugin(async () =>
      makeResponse(epubBuffer, 200, {
        'content-type': 'application/epub+zip',
      }),
    );

    const html = await plugin.parseChapter('Books/Sample/Vol%201.epub');
    assert.ok(html.includes('<h1>Chapter 1</h1>'));
    assert.ok(html.includes('<p>Hello Elscione!</p>'));
    assert.ok(html.includes('<hr />'));
    assert.ok(html.includes('<p>Second section text.</p>'));
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('<img'));
  });

  it('detects Cloudflare managed challenges and directs user to WebView', async () => {
    const plugin = await createPlugin(async () =>
      makeResponse(
        '<html><head><title>Just a moment...</title></head></html>',
        403,
        { 'cf-mitigated': 'challenge' },
      ),
    );

    await assert.rejects(
      () =>
        plugin.popularNovels(1, {
          showLatestNovels: false,
          filters: {
            collection: { value: '/Officially%20Translated%20Light%20Novels/' },
          },
        }),
      /Cloudflare.*WebView/i,
    );
  });

  it('compiles to ES5/CommonJS bundle under .js/plugins/multi/elscione.js', () => {
    assert.ok(fs.existsSync(COMPILED_PLUGIN_PATH));
    const code = fs.readFileSync(COMPILED_PLUGIN_PATH, 'utf8');
    assert.ok(code.includes('elscione'));
    assert.ok(code.includes('@libs/fetch'));
    assert.ok(code.includes('cheerio'));
    assert.ok(code.includes('@libs/filterInputs'));
    assert.ok(code.includes('@libs/novelStatus'));
  });
});
