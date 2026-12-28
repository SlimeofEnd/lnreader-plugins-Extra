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
        '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><script type="text/javascript" src="../js/kobo.js"/></head><body><h1>Chapter 1</h1><p class="body"><span class="koboSpan">Hello Elscione!</span></p><img src="img.png"/><script>bad()</script></body></html>',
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
  return loadPluginInstance(PLUGIN_PATH, {
    overrides: {
      '@libs/fetch': {
        fetchApi: handler,
      },
    },
  });
}

describe('Elscione multi-language plugin', () => {
  it('exposes expected metadata, version 1.2.0, collection and server filters', async () => {
    const plugin = await createPlugin(async () => makeResponse(''));
    assert.equal(plugin.id, 'elscione');
    assert.equal(plugin.name, 'Elscione');
    assert.equal(plugin.site, 'https://server.elsci.one/');
    assert.equal(plugin.icon, 'src/multi/elscione/icon.png');
    assert.equal(plugin.version, '1.2.0');
    assert.ok(plugin.filters.collection.options.length >= 5);
    assert.equal(plugin.filters.server.options.length, 2);
  });

  it('uses GET HTML first on mirror (server.elsci.one) and parses relative & #fallback links', async () => {
    const calls = [];
    const html = `
      <div id="items">
        <a href="..">Parent</a>
        <a href="?C=N;O=D">Sort</a>
      </div>
      <div id="fallback">
        <table>
          <tr><td><a href="./Overlord/">Overlord</a></td></tr>
          <tr><td><a href="86/">86</a></td></tr>
          <tr><td><a href="https://server.elscione.com/Officially%20Translated%20Light%20Novels/Spice%20and%20Wolf/">Spice and Wolf</a></td></tr>
          <tr><td><a href="/Officially%20Translated%20Light%20Novels/notes.pdf">notes.pdf</a></td></tr>
        </table>
      </div>
    `;
    const plugin = await createPlugin(async (url, init) => {
      calls.push(`${init?.method || 'GET'} ${url}`);
      return makeResponse(html);
    });

    const first = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Officially%20Translated%20Light%20Novels/' },
        server: { value: 'https://server.elsci.one/' },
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
      {
        name: 'Spice and Wolf',
        path: 'Officially%20Translated%20Light%20Novels/Spice%20and%20Wolf/',
      },
    ]);
    assert.deepEqual(calls, [
      'GET https://server.elsci.one/Officially%20Translated%20Light%20Novels/',
    ]);

    // Second call uses cache
    await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Officially%20Translated%20Light%20Novels/' },
        server: { value: 'https://server.elsci.one/' },
      },
    });
    assert.equal(calls.length, 1);
  });

  it('uses POST h5ai JSON API first on original server and does not fail if POST hits CF but GET succeeds', async () => {
    const html = `
      <div id="items">
        <div class="item folder"><a href="/Books/Dune/">Dune</a></div>
      </div>
    `;
    const plugin = await createPlugin(async (url, init) => {
      if (init?.method === 'POST') {
        return makeResponse(
          '<html><head><title>Attention Required! | Cloudflare</title></head></html>',
          403,
        );
      }
      return makeResponse(html);
    });

    const results = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Books/' },
        server: { value: 'https://server.elscione.com/' },
      },
    });
    assert.deepEqual(results, [{ name: 'Dune', path: 'Books/Dune/' }]);
  });

  it('falls back from empty mirror HTML shell to POST h5ai JSON API', async () => {
    const plugin = await createPlugin(async (url, init) => {
      if (init?.method === 'POST') {
        return makeResponse(
          JSON.stringify({
            items: [
              { href: '/Books/Dune/' },
              { href: '/Books/Standalone%20Book.epub' },
              { href: '/Books/Ignore.cbz' },
            ],
          }),
        );
      }
      return makeResponse('<div id="items"></div>');
    });

    const results = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        collection: { value: '/Books/' },
        server: { value: 'https://server.elsci.one/' },
      },
    });
    assert.deepEqual(results, [
      { name: 'Dune', path: 'Books/Dune/' },
      { name: 'Standalone Book', path: 'Books/Standalone%20Book.epub' },
    ]);
  });

  it('searches across collections and ranks exact/prefix matches first', async () => {
    const plugin = await createPlugin(async url => {
      if (url.includes('Officially%20Translated%20Light%20Novels')) {
        return makeResponse(
          '<div id="items"><a href="The%20Overlord%20Guide/">Guide</a><a href="Overlord/">Overlord</a></div>',
        );
      }
      if (url.includes('Officially%20Untranslated%20Light%20Novels')) {
        return makeResponse(
          '<div id="items"><a href="Overlord%20JP/">Overlord JP</a></div>',
        );
      }
      return makeResponse('<div id="items"></div>');
    });

    assert.deepEqual(await plugin.searchNovels('  ', 1), []);
    const hits = await plugin.searchNovels('overlord', 1);
    assert.deepEqual(
      hits.map(n => n.name),
      ['Overlord', 'Overlord JP', 'The Overlord Guide'],
    );
  });

  it('recursively collects and naturally sorts EPUB volumes in parseNovel', async () => {
    const plugin = await createPlugin(async url => {
      if (url.endsWith('/Overlord/')) {
        return makeResponse(
          '<div id="items"><a href="Volume%2010.epub">10</a><a href="Volume%202.epub">2</a><a href="Extras/">Extras</a></div>',
        );
      }
      return makeResponse(
        '<div id="items"><a href="Volume%201.epub">1</a></div>',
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
      makeResponse('<div id="items"><a href="book.pdf">book.pdf</a></div>'),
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
    assert.ok(!html.includes('koboSpan'));
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('<img'));
  });

  it('handles missing options, string filter values, mirror fallback, and omits forbidden Origin header', async () => {
    const postHeadersSeen = [];
    const plugin = await createPlugin(async (url, init) => {
      if (init?.method === 'POST') {
        postHeadersSeen.push(init.headers || {});
        const reqBody = JSON.parse(init.body || '{}');
        const dir = (reqBody.items && reqBody.items.href) || '/Books/';
        return makeResponse(
          JSON.stringify({ items: [{ href: `${dir}FallbackBook/` }] }),
        );
      }
      if (url.startsWith('https://server.elsci.one/')) {
        return makeResponse('Blocked', 403, { 'cf-mitigated': 'challenge' });
      }
      return makeResponse('<div id="items"><a href="Dune/">Dune</a></div>');
    });

    // Called with no options object (as some third-party apps do)
    const fallbackResults = await plugin.popularNovels(1);
    assert.deepEqual(fallbackResults, [
      {
        name: 'FallbackBook',
        path: 'Officially%20Translated%20Light%20Novels/FallbackBook/',
      },
    ]);
    assert.equal(postHeadersSeen.length, 1);
    assert.equal(postHeadersSeen[0].Origin, undefined);

    // String filter values instead of { value } objects
    const strFilterResults = await plugin.popularNovels(1, {
      filters: {
        collection: '/Books/',
        server: 'https://server.elscione.com/',
      },
    });
    assert.equal(strFilterResults[0].name, 'FallbackBook');
    assert.equal(strFilterResults[0].path, 'Books/FallbackBook/');
    assert.equal(
      plugin.resolveUrl('https://server.elscione.com/Books/Dune/'),
      'https://server.elscione.com/Books/Dune/',
    );
    assert.equal(plugin.resolveUrl(''), 'https://server.elscione.com/');
  });

  it('extracts large EPUBs via HTTP 206 Range and falls back to blob/FileReader when arrayBuffer is absent', async () => {
    const bigImage = Buffer.alloc(2.4 * 1024 * 1024, 0x41).toString('latin1');
    const rangeEpub = buildTestZip([
      {
        name: 'META-INF/container.xml',
        content:
          '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
        deflate: false,
      },
      {
        name: 'OEBPS/content.opf',
        content:
          '<?xml version="1.0"?><package><manifest><item id="c1" href="text/c1.xhtml"/><item id="i1" href="img/big.bin"/></manifest><spine><itemref idref="c1"/></spine></package>',
      },
      { name: 'OEBPS/img/big.bin', content: bigImage, deflate: false },
      {
        name: 'OEBPS/text/c1.xhtml',
        content:
          '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><script src="../js/kobo.js"/></head><body><p><span class="koboSpan">Elscione Range OK</span></p></body></html>',
      },
    ]);

    let bytesSent = 0;
    const rangePlugin = await createPlugin(async (url, init) => {
      const range = init?.headers?.Range;
      if (!range) {
        bytesSent += rangeEpub.length;
        return makeResponse(rangeEpub, 200, {
          'content-type': 'application/epub+zip',
        });
      }
      const total = rangeEpub.length;
      const suffix = range.match(/^bytes=-(\d+)$/);
      const span = range.match(/^bytes=(\d+)-(\d+)$/);
      const start = suffix
        ? Math.max(0, total - parseInt(suffix[1], 10))
        : parseInt(span[1], 10);
      const end = suffix
        ? total - 1
        : Math.min(total - 1, parseInt(span[2], 10));
      const slice = rangeEpub.subarray(start, end + 1);
      bytesSent += slice.length;
      return makeResponse(slice, 206, {
        'content-type': 'application/epub+zip',
        'content-range': `bytes ${start}-${end}/${total}`,
        'content-length': String(slice.length),
      });
    });
    const rangeHtml = await rangePlugin.parseChapter('Books/Big/Vol1.epub');
    assert.ok(rangeHtml.includes('<p>Elscione Range OK</p>'));
    assert.ok(!rangeHtml.includes('koboSpan'));
    assert.ok(bytesSent < 200 * 1024);

    // Simulate older RN/third-party runtime without response.arrayBuffer()
    const epubBuffer = buildSampleEpub();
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
      const blobPlugin = await createPlugin(async () => ({
        ok: true,
        status: 200,
        headers: {
          get: name =>
            name.toLowerCase() === 'content-type'
              ? 'application/epub+zip'
              : null,
        },
        blob: async () => epubBuffer,
      }));
      const blobHtml = await blobPlugin.parseChapter('Books/Old/Vol1.epub');
      assert.ok(blobHtml.includes('<p>Hello Elscione!</p>'));
    } finally {
      globalThis.FileReader = origFileReader;
    }
  });

  it('detects Cloudflare challenges on both directory and HTML-returned EPUB requests', async () => {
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
            server: { value: 'https://server.elsci.one/' },
          },
        }),
      /Cloudflare.*WebView/i,
    );

    const htmlEpubPlugin = await createPlugin(async () =>
      makeResponse(
        '<html><head><title>Just a moment...</title></head></html>',
        200,
        { 'content-type': 'text/html; charset=utf-8' },
      ),
    );
    await assert.rejects(
      () => htmlEpubPlugin.parseChapter('Books/Sample/Vol%201.epub'),
      /Cloudflare.*WebView/i,
    );
  });

  it('compiles to ES5/CommonJS bundle under .js/plugins/multi/elscione.js', () => {
    assert.ok(fs.existsSync(COMPILED_PLUGIN_PATH));
    const code = fs.readFileSync(COMPILED_PLUGIN_PATH, 'utf8');
    assert.ok(code.includes('elscione'));
    assert.ok(code.includes('1.2.0'));
    assert.ok(code.includes('content-range'));
    assert.ok(code.includes('@libs/fetch'));
    assert.ok(code.includes('cheerio'));
    assert.ok(code.includes('@libs/filterInputs'));
    assert.ok(code.includes('@libs/novelStatus'));
  });
});
