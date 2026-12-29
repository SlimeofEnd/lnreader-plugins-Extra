import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/multi/ireader.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/multi/ireader.js',
);

const INDEX_URL =
  'https://raw.githubusercontent.com/IReaderorg/IReader-extensions/repov2/index.json';
const CUSTOM_REPO_BASE = 'https://custom.example.org/ireader/repov2/';

const MOCK_EXTENSIONS = [
  {
    pkg: 'ireader.allnovel.en',
    apk: 'ireader-en-allnovel-v2.1.apk',
    name: 'AllNovel',
    id: '4368737766418014452',
    lang: 'en',
    code: 1,
    version: '2.1',
    description: 'Read novels online',
    nsfw: false,
    sourceDir: 'allnovel',
    assetsDir: 'multisrc/readnovelfull/allnovel/assets',
  },
  {
    pkg: 'ireader.archiveofourown.en',
    apk: 'ireader-en-archiveofourown-v2.8.apk',
    name: 'ArchiveOfOurOwn',
    id: '4202601623907093252',
    lang: 'en',
    code: 8,
    version: '2.8',
    description: 'Archive Of Our Own (AO3) - fanfiction archive',
    nsfw: true,
    sourceDir: 'main',
  },
  {
    pkg: 'ireader.armtl.ar',
    apk: 'ireader-ar-armtl-v2.2.apk',
    name: 'ArMTL',
    id: 123456789,
    lang: 'ar',
    code: 5,
    version: '2.2',
    description: 'Arabic MTL novels',
    nsfw: false,
    sourceDir: 'armtl',
  },
];

const CUSTOM_EXTENSIONS = [
  {
    pkg: 'ireader.zetacustom.en',
    apk: 'ireader-en-zetacustom-v2.0.apk',
    name: 'ZetaCustom',
    id: '987654321',
    lang: 'en',
    code: 12,
    version: '2.0',
    description: 'Custom repo source',
    nsfw: false,
    sourceDir: 'zetacustom',
  },
];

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
  indexResponse,
  targetPath = PLUGIN_PATH,
  storageImpl = createMemoryStorage(),
) {
  return await loadPluginInstance(targetPath, {
    overrides: {
      '@libs/storage': { storage: storageImpl },
      '@libs/fetch': {
        fetchApi: async url => {
          if (url === INDEX_URL) {
            if (typeof indexResponse === 'function') {
              return indexResponse(url);
            }
            return (
              indexResponse ||
              new Response(JSON.stringify(MOCK_EXTENSIONS), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
            );
          }
          if (
            url === CUSTOM_REPO_BASE + 'index.min.json' ||
            url === CUSTOM_REPO_BASE + 'index.json' ||
            url ===
              'https://raw.githubusercontent.com/example/ireader-fork/repov2/index.min.json'
          ) {
            return new Response(JSON.stringify(CUSTOM_EXTENSIONS), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('Not Found', { status: 404 });
        },
      },
    },
  });
}

describe('IReader Repo Directory plugin', () => {
  it('exposes expected metadata, pluginSettings, and safe default filters', async () => {
    const plugin = await createPlugin();
    assert.equal(plugin.id, 'ireader');
    assert.equal(plugin.name, 'IReader Repo Directory');
    assert.equal(plugin.icon, 'src/multi/ireader/icon.png');
    assert.equal(
      plugin.site,
      'https://github.com/IReaderorg/IReader-extensions',
    );
    assert.equal(plugin.version, '1.3.0');
    assert.ok(plugin.pluginSettings);
    assert.equal(plugin.pluginSettings.repositories.type, 'Text');
    assert.equal(plugin.pluginSettings.repoMode.type, 'Select');
    assert.equal(plugin.pluginSettings.languages.type, 'CheckboxGroup');
    assert.equal(plugin.pluginSettings.nsfwFilter.type, 'Select');
    assert.equal(plugin.pluginSettings.saveEntries.type, 'Switch');
    assert.equal(plugin.filters.repoAction.value, 'follow');
    assert.equal(plugin.filters.nsfw.value, 'follow');
  });

  it('never overwrites Plugin Settings when LNReader sends default plugin.filters on mount', async () => {
    const mem = createMemoryStorage();
    mem.set('repositories', CUSTOM_REPO_BASE + 'index.min.json');
    mem.set('repoMode', 'saved');
    mem.set('languages', ['en']);
    mem.set('saveEntries', true);
    const plugin = await createPlugin(undefined, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1, { filters: plugin.filters });
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'ZetaCustom [EN] [CUSTOM]');
    assert.equal(mem.get('repoMode'), 'saved');
    assert.equal(mem.get('saveEntries'), true);

    mem.set('repoMode', 'default');
    mem.set('languages', []);
    mem.set('nsfwFilter', 'nsfw');
    const nsfwDefault = await plugin.popularNovels(1, {
      filters: plugin.filters,
    });
    assert.equal(nsfwDefault.length, 1);
    assert.equal(nsfwDefault[0].name, 'ArchiveOfOurOwn [EN] [NSFW]');

    // Clearing repositories in Plugin Settings leaves zero ghost repos
    mem.set('repoMode', 'saved');
    mem.set('repositories', '');
    await assert.rejects(
      () => plugin.popularNovels(1, { filters: plugin.filters }),
      /No custom IReader repositories/,
    );
  });

  it('auto-resolves GitHub bare repo URLs and puts custom repos and errors first', async () => {
    const mem = createMemoryStorage();
    const plugin = await createPlugin(undefined, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1, {
      filters: {
        customRepo: 'https://github.com/example/ireader-fork',
        repoAction: 'use',
      },
    });
    assert.equal(list[0].name, 'ZetaCustom [EN] [CUSTOM]');
    assert.ok(list.some(x => x.name === 'AllNovel [EN]'));

    mem.set('repositories', 'https://broken.example.org/ireader/');
    const errList = await plugin.popularNovels(1, { filters: plugin.filters });
    assert.match(errList[0].name, /^\[REPO ERROR\]/);
  });

  it('lists, filters by lang/nsfw, sorts by code, and handles missing options', async () => {
    const plugin = await createPlugin();
    const all = await plugin.popularNovels(1);
    assert.equal(all.length, 3);
    assert.equal(all[0].name, 'AllNovel [EN]');
    assert.equal(
      all[0].cover,
      'https://raw.githubusercontent.com/IReaderorg/IReader-extensions/repov2/icon/ireader-en-allnovel-v2.1.png',
    );

    const nsfwOnly = await plugin.popularNovels(1, {
      filters: { nsfw: 'nsfw' },
    });
    assert.equal(nsfwOnly.length, 1);
    assert.equal(nsfwOnly[0].name, 'ArchiveOfOurOwn [EN] [NSFW]');

    const arOnly = await plugin.popularNovels(1, {
      filters: { lang: { value: 'ar' }, nsfw: { value: 'sfw' } },
    });
    assert.equal(arOnly.length, 1);
    assert.equal(arOnly[0].name, 'ArMTL [AR]');

    const byCode = await plugin.popularNovels(1, {
      showLatestNovels: true,
    });
    assert.equal(byCode[0].name, 'ArchiveOfOurOwn [EN] [NSFW]');
  });

  it('adds, persists, searches, removes, clears, bookmarks offline, and compiles', async () => {
    const mem = createMemoryStorage();
    const plugin = await createPlugin(undefined, PLUGIN_PATH, mem);

    await assert.rejects(
      () => plugin.popularNovels(1, { filters: { customRepo: 'not-a-url' } }),
      /Invalid IReader repository URL/,
    );

    const combined = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE + 'index.min.json' },
    });
    assert.equal(combined[0].name, 'ZetaCustom [EN] [CUSTOM]');

    const searchHits = await plugin.searchNovels('zetacustom [en]', 1);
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

    // Offline bookmark check
    let offline = false;
    const mem2 = createMemoryStorage();
    const offlinePlugin = await createPlugin(
      () =>
        offline
          ? new Response('Offline', { status: 503 })
          : new Response(JSON.stringify(MOCK_EXTENSIONS), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
      PLUGIN_PATH,
      mem2,
    );
    const list = await offlinePlugin.popularNovels(1, {
      filters: { saveEntries: true },
    });
    const allNovel = list.find(x => x.name === 'AllNovel [EN]');
    await offlinePlugin.parseNovel(allNovel.path);
    offline = true;
    const savedList = await offlinePlugin.popularNovels(1, {
      filters: { view: 'saved' },
    });
    assert.equal(savedList.length, 1);
    const offlineHtml = await offlinePlugin.parseChapter(savedList[0].path);
    assert.match(offlineHtml, /Bookmarked privately inside LNReader/);

    if (fs.existsSync(COMPILED_PLUGIN_PATH)) {
      const compiled = await createPlugin(undefined, COMPILED_PLUGIN_PATH);
      assert.equal(compiled.id, 'ireader');
      assert.equal(compiled.version, '1.3.0');
    }
  });
});
