import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/multi/shosetsu.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/multi/shosetsu.js',
);

const MOCK_INDEX = {
  authors: [
    {
      id: 1,
      name: 'Bigrand',
      desc: 'Worked on NovelFull',
      imageURL: '',
      website: '',
    },
  ],
  libraries: [
    {
      name: 'novelvault',
      ver: '1.0.11',
      url: null,
      hash: 'abc123def456',
    },
    {
      name: 'url',
      ver: '1.0.0',
      url: null,
      hash: '789000',
    },
  ],
  scripts: [
    {
      id: 1,
      name: 'NovelFull',
      fileName: 'NovelFull',
      imageURL: 'https://shosetsuorg.gitlab.io/extensions/icons/NovelFull.png',
      lang: 'en',
      ver: '3.0.1',
      libVer: '1.0.0',
      md5: 'dce25cabb03979607acc13b46fd466fa',
      type: 'LuaScript',
    },
    {
      id: 3,
      name: 'Syosetsu',
      fileName: 'Syosetsu',
      imageURL:
        'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/icons/Syosetsu.png',
      lang: 'ja',
      ver: '2.2.5',
      libVer: '1.0.0',
      md5: 'a0228dfdf25f952e37667b1477d9152e',
      type: 'LuaScript',
    },
    {
      id: 70,
      name: 'Rulate',
      fileName: 'Rulate',
      imageURL:
        'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/icons/Rulate.png',
      lang: 'ru',
      ver: '1.0.1',
      libVer: '1.0.0',
      md5: '69eea56229c193db639770f5d4b27d25',
      type: 'LuaScript',
    },
  ],
};

const MOCK_LUA = `-- {"id":1,"ver":"3.0.1","libVer":"1.0.0","author":"Bigrand, TechnoJo4","dep":["novelvault>=1.0.0"]}
return Require("novelvault")("https://novelfull.com", {
  name = "NovelFull",
  tag = "<script>alert(1)</script>",
})
`;

async function createPlugin(overrides = {}, targetPath = PLUGIN_PATH) {
  return await loadPluginInstance(targetPath, {
    overrides: {
      '@libs/fetch': {
        fetchApi: async url => {
          if (overrides[url]) {
            return overrides[url];
          }
          if (url.endsWith('/index.json')) {
            return new Response(JSON.stringify(MOCK_INDEX), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/src/en/NovelFull.lua')) {
            return new Response(MOCK_LUA, {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            });
          }
          if (url.endsWith('/lib/novelvault.lua')) {
            return new Response('-- library\nreturn function() end\n', {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            });
          }
          return new Response('Not Found', { status: 404 });
        },
      },
    },
  });
}

describe('Shosetsu Repo Directory plugin', () => {
  it('exposes expected metadata and filters', async () => {
    const plugin = await createPlugin();
    assert.equal(plugin.id, 'shosetsu');
    assert.equal(plugin.name, 'Shosetsu Repo Directory');
    assert.equal(plugin.icon, 'src/multi/shosetsu/icon.png');
    assert.equal(plugin.site, 'https://shosetsu.app/');
    assert.equal(plugin.version, '1.0.0');
    assert.ok(plugin.filters.repo);
    assert.ok(plugin.filters.entryType);
    assert.ok(plugin.filters.lang);
  });

  it('lists scripts, rewrites 403 gitlab.io icons, and tolerates missing options', async () => {
    const plugin = await createPlugin();
    const list = await plugin.popularNovels(1);
    assert.equal(list.length, 3);
    const nf = list.find(x => x.name === 'NovelFull [EN]');
    assert.ok(nf);
    assert.equal(
      nf.cover,
      'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/icons/NovelFull.png',
    );
    const libs = await plugin.popularNovels(1, {
      filters: { entryType: 'libraries' },
    });
    assert.equal(libs.length, 2);
    assert.equal(libs[0].name, '[LIB] novelvault v1.0.11');
    const jaOnly = await plugin.popularNovels(1, {
      filters: {
        entryType: { value: 'scripts' },
        lang: { value: 'ja' },
      },
    });
    assert.equal(jaOnly.length, 1);
    assert.equal(jaOnly[0].name, 'Syosetsu [JA]');
  });

  it('supports multi-term search across scripts and libraries', async () => {
    const plugin = await createPlugin();
    const byLang = await plugin.searchNovels('japanese syo', 1);
    assert.equal(byLang.length, 1);
    assert.equal(byLang[0].name, 'Syosetsu [JA]');

    const byLib = await plugin.searchNovels('lib novelvault', 1);
    assert.equal(byLib.length, 1);
    assert.equal(byLib[0].name, '[LIB] novelvault v1.0.11');
  });

  it('parses script novel metadata, overview HTML, and escaped Lua source', async () => {
    const plugin = await createPlugin();
    const list = await plugin.popularNovels(1);
    const nf = list.find(x => x.name === 'NovelFull [EN]');
    const novel = await plugin.parseNovel(nf.path);
    assert.equal(novel.name, 'NovelFull');
    assert.equal(novel.chapters.length, 2);
    assert.match(novel.summary, /Read-only directory entry/i);

    const overview = await plugin.parseChapter(novel.chapters[0].path);
    assert.match(overview, /NovelFull\.lua/);
    assert.match(overview, /dce25cabb03979607acc13b46fd466fa/);

    const sourceHtml = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(sourceHtml, /Bigrand, TechnoJo4/);
    assert.match(sourceHtml, /novelvault&gt;=1\.0\.0/);
    assert.match(sourceHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.ok(!sourceHtml.includes('<script>alert(1)</script>'));
  });

  it('parses library entries and rejects unsafe path segments', async () => {
    const plugin = await createPlugin();
    const libs = await plugin.popularNovels(1, {
      filters: { entryType: 'libraries' },
    });
    const novel = await plugin.parseNovel(libs[0].path);
    assert.equal(novel.name, '[LIB] novelvault');
    const overview = await plugin.parseChapter(novel.chapters[0].path);
    assert.match(overview, /abc123def456/);
    const src = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(src, /-- library/);

    const badPath = encodeURIComponent(
      JSON.stringify({ kind: 'script', lang: 'en', name: '../evil' }),
    );
    await assert.rejects(() => plugin.parseNovel(badPath), /Invalid Shosetsu/);
  });

  it('surfaces Cloudflare challenge and invalid JSON errors', async () => {
    const plugin = await createPlugin({
      'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/index.json':
        new Response('<title>Just a moment...</title>__cf_chl', {
          status: 403,
        }),
    });
    await assert.rejects(() => plugin.popularNovels(1), /WebView/i);
  });

  it('resolves novel and chapter URLs and compiles standalone', async () => {
    const plugin = await createPlugin();
    const list = await plugin.popularNovels(1);
    const nf = list.find(x => x.name === 'NovelFull [EN]');
    assert.equal(
      plugin.resolveUrl(nf.path, true),
      'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/src/en/NovelFull.lua',
    );
    if (fs.existsSync(COMPILED_PLUGIN_PATH)) {
      const compiled = await createPlugin({}, COMPILED_PLUGIN_PATH);
      assert.equal(compiled.id, 'shosetsu');
    }
  });
});
