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
    pkg: 'ireader.customsite.en',
    apk: 'ireader-en-customsite-v2.0.apk',
    name: 'CustomSite',
    id: '987654321',
    lang: 'en',
    code: 12,
    version: '2.0',
    description: 'Custom repo source',
    nsfw: false,
    sourceDir: 'customsite',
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
            url === CUSTOM_REPO_BASE + 'index.json'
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
  it('exposes expected metadata and filters', async () => {
    const plugin = await createPlugin();
    assert.equal(plugin.id, 'ireader');
    assert.equal(plugin.name, 'IReader Repo Directory');
    assert.equal(plugin.icon, 'src/multi/ireader/icon.png');
    assert.equal(
      plugin.site,
      'https://github.com/IReaderorg/IReader-extensions',
    );
    assert.equal(plugin.version, '1.2.0');
    assert.ok(plugin.pluginSettings);
    assert.equal(plugin.pluginSettings.repositories.type, 'Text');
    assert.equal(plugin.pluginSettings.repoMode.type, 'Select');
    assert.equal(plugin.pluginSettings.languages.type, 'CheckboxGroup');
    assert.equal(plugin.pluginSettings.nsfwFilter.type, 'Select');
    assert.equal(plugin.pluginSettings.saveEntries.type, 'Switch');
    assert.ok(plugin.filters.customRepo);
    assert.ok(plugin.filters.repoAction);
    assert.ok(plugin.filters.view);
    assert.ok(plugin.filters.lang);
    assert.ok(plugin.filters.nsfw);
    assert.ok(plugin.filters.sort);
    assert.ok(plugin.filters.saveEntries);
  });

  it('honors values written by LNReader Plugin Settings screen directly in @libs/storage', async () => {
    const mem = createMemoryStorage();
    // Simulate LNReader PluginDetailsScreen saving settings to Storage('ireader')
    mem.set('repositories', CUSTOM_REPO_BASE + 'index.min.json');
    mem.set('repoMode', 'saved');
    mem.set('languages', ['en']);
    const plugin = await createPlugin(undefined, PLUGIN_PATH, mem);
    const list = await plugin.popularNovels(1);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'CustomSite [EN] [CUSTOM]');

    // Switching repoMode to default + nsfwFilter to nsfw filters default repo
    mem.set('repoMode', 'default');
    mem.set('languages', []);
    mem.set('nsfwFilter', 'nsfw');
    const nsfwDefault = await plugin.popularNovels(1);
    assert.equal(nsfwDefault.length, 1);
    assert.equal(nsfwDefault[0].name, 'ArchiveOfOurOwn [EN] [NSFW]');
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

  it('adds, persists, searches, removes, and clears custom repos in private storage', async () => {
    const mem = createMemoryStorage();
    const plugin = await createPlugin(undefined, PLUGIN_PATH, mem);

    await assert.rejects(
      () =>
        plugin.popularNovels(1, {
          filters: { customRepo: 'not-a-url' },
        }),
      /Invalid IReader repository URL/,
    );

    const combined = await plugin.popularNovels(1, {
      filters: { customRepo: CUSTOM_REPO_BASE + 'index.min.json' },
    });
    assert.ok(combined.some(x => x.name === 'CustomSite [EN] [CUSTOM]'));
    assert.ok(combined.some(x => x.name === 'AllNovel [EN]'));

    const savedOnly = await plugin.popularNovels(1, {
      filters: { repoAction: 'saved' },
    });
    assert.equal(savedOnly.length, 1);
    assert.equal(savedOnly[0].name, 'CustomSite [EN] [CUSTOM]');

    const searchHits = await plugin.searchNovels('customsite [en]', 1);
    assert.equal(searchHits.length, 1);

    const customNovel = await plugin.parseNovel(savedOnly[0].path);
    assert.equal(customNovel.name, 'CustomSite');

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

  it('bookmarks metadata privately in @libs/storage and reads it offline', async () => {
    const mem = createMemoryStorage();
    let offline = false;
    const plugin = await createPlugin(
      () =>
        offline
          ? new Response('Offline', { status: 503 })
          : new Response(JSON.stringify(MOCK_EXTENSIONS), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
      PLUGIN_PATH,
      mem,
    );

    const list = await plugin.popularNovels(1, {
      filters: { saveEntries: true },
    });
    const allNovel = list.find(x => x.name === 'AllNovel [EN]');
    await plugin.parseNovel(allNovel.path);

    const savedList = await plugin.popularNovels(1, {
      filters: { view: 'saved' },
    });
    assert.equal(savedList.length, 1);
    assert.equal(savedList[0].name, 'AllNovel [EN] [SAVED]');

    offline = true;
    const offlineHtml = await plugin.parseChapter(savedList[0].path);
    assert.match(offlineHtml, /Bookmarked privately inside LNReader/);

    const afterClear = await plugin.popularNovels(1, {
      filters: { repoAction: 'clearSaved', view: 'saved' },
    });
    assert.equal(afterClear.length, 0);
  });

  it('supports multi-term search across package, lang, and description', async () => {
    const plugin = await createPlugin();
    const matches = await plugin.searchNovels('arabic mtl', 1);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].name, 'ArMTL [AR]');

    const byPkg = await plugin.searchNovels('archiveofourown', 1);
    assert.equal(byPkg.length, 1);
    assert.equal(byPkg[0].name, 'ArchiveOfOurOwn [EN] [NSFW]');
  });

  it('parses novel details and chapter metadata with APK download links', async () => {
    const plugin = await createPlugin();
    const all = await plugin.popularNovels(1);
    const allNovel = all.find(x => x.name === 'AllNovel [EN]');
    const novel = await plugin.parseNovel(allNovel.path);
    assert.equal(novel.name, 'AllNovel');
    assert.match(novel.summary, /private plugin storage/i);
    assert.match(novel.summary, /PathClassLoader/i);
    assert.equal(novel.chapters.length, 1);

    const html = await plugin.parseChapter(novel.chapters[0].path);
    assert.match(
      html,
      /https:\/\/raw\.githubusercontent\.com\/IReaderorg\/IReader-extensions\/repov2\/apk\/ireader-en-allnovel-v2\.1\.apk/,
    );
    assert.match(html, /multisrc\/readnovelfull\/allnovel\/assets/);
    assert.match(html, /js\/js-index\.json/);
  });

  it('surfaces HTTP errors and rejects invalid item paths', async () => {
    const plugin = await createPlugin(
      new Response('Server Error', { status: 500 }),
    );
    await assert.rejects(() => plugin.popularNovels(1), /HTTP 500/);
    await assert.rejects(
      () => plugin.parseNovel('not-json'),
      /Invalid IReader/,
    );
  });

  it('resolves GitHub URL and compiles standalone', async () => {
    const plugin = await createPlugin();
    const all = await plugin.popularNovels(1);
    assert.match(
      plugin.resolveUrl(all[0].path),
      /https:\/\/github\.com\/IReaderorg\/IReader-extensions/,
    );
    if (fs.existsSync(COMPILED_PLUGIN_PATH)) {
      const compiled = await createPlugin(undefined, COMPILED_PLUGIN_PATH);
      assert.equal(compiled.id, 'ireader');
      assert.equal(compiled.version, '1.2.0');
    }
  });
});
