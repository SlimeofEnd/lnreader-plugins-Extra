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

const CUSTOM_REPO_BASE = 'https://custom.example.org/shosetsu/';
const CUSTOM_INDEX = {
  libraries: [],
  scripts: [
    {
      id: 999,
      name: 'CustomSource',
      fileName: 'CustomSource',
      imageURL: 'icons/CustomSource.png',
      lang: 'en',
      ver: '1.2.3',
      libVer: '1.0.0',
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

function createMemoryStorage() {
  const db = {};
  return {
    get: key => db[key],
    set: (key, val) => {
      db[key] = val;
    },
    delete: key => {
      delete db[key];
    },
    clearAll: () => {
      for (const k of Object.keys(db)) {
        delete db[k];
      }
    },
    getAllKeys: () => Object.keys(db),
  };
}

async function createPlugin(
  overrides = {},
  targetPath = PLUGIN_PATH,
  storageImpl = createMemoryStorage(),
) {
  return await loadPluginInstance(targetPath, {
    overrides: {
      '@libs/storage': { storage: storageImpl },
      '@libs/fetch': {
        fetchApi: async url => {
          if (overrides[url]) {
            return typeof overrides[url] === 'function'
              ? overrides[url](url)
              : overrides[url];
          }
          if (url === CUSTOM_REPO_BASE + 'index.json') {
            return new Response(JSON.stringify(CUSTOM_INDEX), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url === CUSTOM_REPO_BASE + 'src/en/CustomSource.lua') {
            return new Response('-- {"id":999,"author":"Custom"}\nreturn {}', {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            });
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
    assert.equal(plugin.version, '1.2.0');
    assert.ok(plugin.pluginSettings);
    assert.equal(plugin.pluginSettings.repositories.type, 'Text');
    assert.equal(plugin.pluginSettings.repoMode.type, 'Select');
    assert.equal(plugin.pluginSettings.languages.type, 'CheckboxGroup');
    assert.equal(plugin.pluginSettings.showIds.type, 'Switch');
    assert.equal(plugin.pluginSettings.cacheScripts.type, 'Switch');
    assert.ok(plugin.filters.customRepo);
    assert.ok(plugin.filters.repoAction);
    assert.ok(plugin.filters.entryType);
    assert.ok(plugin.filters.lang);
    assert.ok(plugin.filters.cacheScripts);
  });

  it('honors values written by LNReader Plugin Settings screen directly in @libs/storage', async () => {
    const mem = createMemoryStorage();
    // Simulate LNReader PluginDetailsScreen saving settings to Storage('shosetsu')
    mem.set('repositories', CUSTOM_REPO_BASE + 'index.json');
    mem.set('repoMode', 'saved');
    mem.set('languages', ['en']);
    mem.set('showIds', true);
    const plugin = await createPlugin({}, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'CustomSource [EN] (#999) [CUSTOM]');

    // Switching repoMode to default ignores saved repos
    mem.set('repoMode', 'default');
    mem.set('languages', ['ja']);
    const jaDefault = await plugin.popularNovels(1);
    assert.equal(jaDefault.length, 1);
    assert.equal(jaDefault[0].name, 'Syosetsu [JA] (#3)');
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

  it('adds, persists, searches, removes, and clears custom repos in private storage', async () => {
    const mem = createMemoryStorage();
    const plugin = await createPlugin({}, PLUGIN_PATH, mem);

    // Invalid URL rejected without saving
    await assert.rejects(
      () =>
        plugin.popularNovels(1, {
          filters: { customRepo: 'ftp://bad.example.com/repo' },
        }),
      /Invalid Shosetsu repository URL/,
    );

    // Add valid custom repo (with index.json suffix stripped cleanly)
    const combined = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE + 'index.json' },
    });
    assert.ok(combined.some(x => x.name === 'CustomSource [EN] [CUSTOM]'));
    assert.ok(combined.some(x => x.name === 'NovelFull [EN]'));

    // Saved-only mode persists across empty customRepo
    const savedOnly = await plugin.popularNovels(1, {
      filters: { repoAction: 'saved' },
    });
    assert.equal(savedOnly.length, 1);
    assert.equal(savedOnly[0].name, 'CustomSource [EN] [CUSTOM]');

    // searchNovels searches saved repos
    const searchHits = await plugin.searchNovels('CustomSource [EN]', 1);
    assert.equal(searchHits.length, 1);

    // Remove entered custom repo
    const afterRemove = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE, repoAction: 'remove' },
    });
    assert.ok(!afterRemove.some(x => x.name.includes('[CUSTOM]')));

    // Add back then clear all
    await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE },
    });
    const afterClear = await plugin.popularNovels(1, {
      filters: { repoAction: 'clear' },
    });
    assert.ok(!afterClear.some(x => x.name.includes('[CUSTOM]')));
  });

  it('caches viewed .lua scripts privately in @libs/storage and reads them offline', async () => {
    const mem = createMemoryStorage();
    let offline = false;
    const plugin = await createPlugin(
      {
        'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/index.json': () =>
          offline
            ? new Response('Offline', { status: 503 })
            : new Response(JSON.stringify(MOCK_INDEX), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
        'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/src/en/NovelFull.lua':
          () =>
            offline
              ? new Response('Offline', { status: 503 })
              : new Response(MOCK_LUA, {
                  status: 200,
                  headers: { 'content-type': 'text/plain' },
                }),
      },
      PLUGIN_PATH,
      mem,
    );

    const list = await plugin.popularNovels(1, {
      filters: { cacheScripts: true },
    });
    const nf = list.find(x => x.name === 'NovelFull [EN]');
    const novel = await plugin.parseNovel(nf.path);
    const srcHtml = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(srcHtml, /Saved privately inside LNReader plugin storage/);

    // Verify private cache listing
    const cachedList = await plugin.popularNovels(1, {
      filters: { entryType: 'cached' },
    });
    assert.equal(cachedList.length, 1);
    assert.equal(cachedList[0].name, 'NovelFull [EN] [SAVED]');

    // Go offline and verify cached script still loads
    offline = true;
    const offlineSrc = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(offlineSrc, /Loaded from LNReader private plugin cache/);

    // Clear private script cache
    const afterClear = await plugin.popularNovels(1, {
      filters: { repoAction: 'clearCache', entryType: 'cached' },
    });
    assert.equal(afterClear.length, 0);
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
    assert.match(novel.summary, /privately inside LNReader/i);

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

  it('surfaces Cloudflare challenge errors', async () => {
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
      assert.equal(compiled.version, '1.2.0');
    }
  });
});
