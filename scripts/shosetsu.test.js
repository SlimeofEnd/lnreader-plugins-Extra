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
      name: 'ZetaCustom',
      fileName: 'ZetaCustom',
      imageURL: 'icons/ZetaCustom.png',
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
          if (url === CUSTOM_REPO_BASE + 'src/en/ZetaCustom.lua') {
            return new Response('-- {"id":999,"author":"Custom"}\nreturn {}', {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            });
          }
          if (
            url ===
            'https://raw.githubusercontent.com/example/shosetsu-fork/main/index.min.json'
          ) {
            return new Response(JSON.stringify(CUSTOM_INDEX), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (
            url ===
            'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/index.json'
          ) {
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
  it('exposes expected metadata, pluginSettings, and safe default filters', async () => {
    const plugin = await createPlugin();
    assert.equal(plugin.id, 'shosetsu');
    assert.equal(plugin.name, 'Shosetsu Repo Directory');
    assert.equal(plugin.icon, 'src/multi/shosetsu/icon.png');
    assert.equal(plugin.site, 'https://shosetsu.app/');
    assert.equal(plugin.version, '1.3.0');
    assert.ok(plugin.pluginSettings);
    assert.equal(plugin.pluginSettings.repositories.type, 'Text');
    assert.equal(plugin.pluginSettings.repoMode.type, 'Select');
    assert.equal(plugin.pluginSettings.languages.type, 'CheckboxGroup');
    assert.equal(plugin.pluginSettings.showIds.type, 'Switch');
    assert.equal(plugin.pluginSettings.cacheScripts.type, 'Switch');
    // Crucial regression check: default repoAction MUST be 'follow' so LNReader mount never wipes Plugin Settings
    assert.equal(plugin.filters.repoAction.value, 'follow');
  });

  it('never overwrites Plugin Settings when LNReader sends default plugin.filters on mount', async () => {
    const mem = createMemoryStorage();
    mem.set('repositories', CUSTOM_REPO_BASE + 'index.json');
    mem.set('repoMode', 'saved');
    mem.set('languages', ['en']);
    mem.set('showIds', true);
    mem.set('cacheScripts', true);

    const plugin = await createPlugin({}, PLUGIN_PATH, mem);
    // Simulate LNReader useBrowseSource.ts passing plugin.filters verbatim
    const list = await plugin.popularNovels(1, { filters: plugin.filters });
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'ZetaCustom [EN] (#999) [CUSTOM]');
    assert.equal(mem.get('repoMode'), 'saved');
    assert.equal(mem.get('cacheScripts'), true);

    // Clearing repositories in Plugin Settings leaves zero ghost repos
    mem.set('repositories', '');
    await assert.rejects(
      () => plugin.popularNovels(1, { filters: plugin.filters }),
      /No custom Shosetsu repositories/,
    );
  });

  it('auto-resolves GitHub bare/tree URLs with index.min.json and puts custom repos first', async () => {
    const mem = createMemoryStorage();
    const plugin = await createPlugin({}, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1, {
      filters: {
        customRepo: {
          type: 'Text',
          value: 'https://github.com/example/shosetsu-fork',
        },
        repoAction: { type: 'Picker', value: 'use' },
      },
    });
    assert.equal(list[0].name, 'ZetaCustom [EN] [CUSTOM]');
    assert.ok(list.some(x => x.name === 'NovelFull [EN]'));
  });

  it('surfaces broken custom repos loudly instead of swallowing errors', async () => {
    const mem = createMemoryStorage();
    mem.set('repositories', 'https://broken.example.org/shosetsu/');
    mem.set('repoMode', 'use');
    const plugin = await createPlugin({}, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1, { filters: plugin.filters });
    assert.match(list[0].name, /^\[REPO ERROR\]/);
    const errNovel = await plugin.parseNovel(list[0].path);
    assert.equal(errNovel.name, 'Repository Error');
    const errHtml = await plugin.parseChapter(errNovel.chapters[0].path);
    assert.match(errHtml, /Repository Load Failed/);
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

    await assert.rejects(
      () =>
        plugin.popularNovels(1, {
          filters: { customRepo: 'ftp://bad.example.com/repo' },
        }),
      /Invalid Shosetsu repository URL/,
    );

    const combined = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE + 'index.json' },
    });
    assert.equal(combined[0].name, 'ZetaCustom [EN] [CUSTOM]');
    assert.ok(combined.some(x => x.name === 'NovelFull [EN]'));

    const savedOnly = await plugin.popularNovels(1, {
      filters: { repoAction: 'saved' },
    });
    assert.equal(savedOnly.length, 1);
    assert.equal(savedOnly[0].name, 'ZetaCustom [EN] [CUSTOM]');

    const searchHits = await plugin.searchNovels('ZetaCustom [EN]', 1);
    assert.equal(searchHits.length, 1);

    const afterRemove = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE, repoAction: 'remove' },
    });
    assert.ok(!afterRemove.some(x => x.name.includes('[CUSTOM]')));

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

    const cachedList = await plugin.popularNovels(1, {
      filters: { entryType: 'cached' },
    });
    assert.equal(cachedList.length, 1);
    assert.equal(cachedList[0].name, 'NovelFull [EN] [SAVED]');

    offline = true;
    const offlineSrc = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(offlineSrc, /Loaded from LNReader private plugin cache/);

    const afterClear = await plugin.popularNovels(1, {
      filters: { repoAction: 'clearCache', entryType: 'cached' },
    });
    assert.equal(afterClear.length, 0);
  });

  it('parses script metadata, library entries, rejects traversal, surfaces challenges, and compiles', async () => {
    const plugin = await createPlugin();
    const list = await plugin.popularNovels(1);
    const nf = list.find(x => x.name === 'NovelFull [EN]');
    const novel = await plugin.parseNovel(nf.path);
    const sourceHtml = await plugin.parseChapter(novel.chapters[1].path);
    assert.match(sourceHtml, /Bigrand, TechnoJo4/);
    assert.match(sourceHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

    const badPath = encodeURIComponent(
      JSON.stringify({ kind: 'script', lang: 'en', name: '../evil' }),
    );
    await assert.rejects(() => plugin.parseNovel(badPath), /Invalid Shosetsu/);

    const cfPlugin = await createPlugin({
      'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/index.json':
        new Response('<title>Just a moment...</title>__cf_chl', {
          status: 403,
        }),
    });
    await assert.rejects(() => cfPlugin.popularNovels(1), /WebView/i);

    assert.equal(
      plugin.resolveUrl(nf.path, true),
      'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/src/en/NovelFull.lua',
    );
    if (fs.existsSync(COMPILED_PLUGIN_PATH)) {
      const compiled = await createPlugin({}, COMPILED_PLUGIN_PATH);
      assert.equal(compiled.id, 'shosetsu');
      assert.equal(compiled.version, '1.3.0');
    }
  });
});
