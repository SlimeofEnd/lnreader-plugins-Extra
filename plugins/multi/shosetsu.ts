import { fetchApi } from '@libs/fetch';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { storage } from '@libs/storage';
import { Plugin } from '@/types/plugin';

const DEFAULT_REPO_URL = 'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/';
const SITE_URL = 'https://shosetsu.app/';
const PAGE_SIZE = 24;
const CACHE_TTL_MS = 5 * 60 * 1000;

const STORAGE_CUSTOM_REPOS = 'custom_repos_v1';
const STORAGE_CACHED_SCRIPTS = 'cached_scripts_v1';

// Native LNReader Plugin Details -> Settings keys (read/written by host UI via Storage(pluginId))
const SETTING_REPOS = 'repositories';
const SETTING_REPO_MODE = 'repoMode';
const SETTING_LANGUAGES = 'languages';
const SETTING_SHOW_IDS = 'showIds';
const SETTING_CACHE_SCRIPTS = 'cacheScripts';

const HEADERS = {
  Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
};

const LANG_NAMES: Record<string, string> = {
  all: 'Multi',
  ar: 'Arabic',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  ja: 'Japanese',
  pt: 'Portuguese',
  ru: 'Russian',
};

type ShosetsuAuthor = {
  id?: number;
  name?: string;
  desc?: string;
  imageURL?: string;
  website?: string;
};

type ShosetsuLibrary = {
  name?: string;
  ver?: string;
  url?: string | null;
  hash?: string;
};

type ShosetsuScript = {
  id?: number;
  name?: string;
  fileName?: string;
  imageURL?: string;
  lang?: string;
  ver?: string;
  libVer?: string;
  md5?: string;
  type?: string;
};

type ShosetsuRepoIndex = {
  authors?: ShosetsuAuthor[];
  libraries?: ShosetsuLibrary[];
  scripts?: ShosetsuScript[];
};

type ParsedLuaHeader = {
  id?: number;
  ver?: string;
  libVer?: string;
  author?: string;
  dep?: string[];
  repo?: string;
};

type CachedRepo = {
  fetchedAt: number;
  index: ShosetsuRepoIndex;
};

type NormalizedRepo = {
  baseUrl: string;
  indexUrl: string;
};

type DecodedNovelPath = {
  repo: string;
  kind: 'script' | 'lib';
  lang: string;
  name: string;
};

type PrivateCachedEntry = {
  key: string;
  repo: string;
  kind: 'script' | 'lib';
  lang: string;
  name: string;
  displayName: string;
  ver: string;
  cover: string;
  sourceUrl: string;
  savedAt: string;
  content: string;
};

const repoCache: Record<string, CachedRepo> = {};

function safeStorageGet<T>(key: string): T | undefined {
  try {
    if (storage && typeof storage.get === 'function') {
      return storage.get(key) as T | undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function safeStorageSet<T>(key: string, value: T): void {
  try {
    if (storage && typeof storage.set === 'function') {
      storage.set(key, value);
    }
  } catch {
    // Ignore storage write failures on constrained runtimes.
  }
}

function safeStorageDelete(key: string): void {
  try {
    if (storage && typeof storage.delete === 'function') {
      storage.delete(key);
    }
  } catch {
    // Ignore storage delete failures.
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseRepoInput(raw: string): NormalizedRepo | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return null;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  const clean = trimmed.replace(/[?#].*$/, '');
  if (/\/index(?:\.min)?\.json$/i.test(clean)) {
    const slash = clean.lastIndexOf('/');
    const baseUrl = clean.slice(0, slash + 1);
    return { baseUrl, indexUrl: clean };
  }
  const baseUrl = clean.charAt(clean.length - 1) === '/' ? clean : clean + '/';
  return { baseUrl, indexUrl: baseUrl + 'index.json' };
}

function splitRepoInputs(raw: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return [];
  }
  return trimmed
    .split(/[\s,;]+/)
    .map(part => part.trim())
    .filter(Boolean);
}

function normalizeRepoUrl(url: string): string {
  const parsed = parseRepoInput(url);
  return parsed ? parsed.baseUrl : DEFAULT_REPO_URL;
}

function getRepoIndexUrl(
  repoUrl: string,
  savedRepos: NormalizedRepo[],
): string {
  const base = normalizeRepoUrl(repoUrl);
  for (const r of savedRepos) {
    if (r.baseUrl === base) {
      return r.indexUrl;
    }
  }
  const parsed = parseRepoInput(repoUrl);
  return parsed ? parsed.indexUrl : DEFAULT_REPO_URL + 'index.json';
}

function getSavedRepos(): NormalizedRepo[] {
  const result: NormalizedRepo[] = [];
  const seen: Record<string, boolean> = {};

  // 1. URLs entered via native LNReader Plugin Settings -> "Repositories"
  const settingRaw = safeStorageGet<unknown>(SETTING_REPOS);
  if (typeof settingRaw === 'string') {
    for (const tok of splitRepoInputs(settingRaw)) {
      const parsed = parseRepoInput(tok);
      if (parsed && !seen[parsed.baseUrl]) {
        seen[parsed.baseUrl] = true;
        result.push(parsed);
      }
    }
  }

  // 2. URLs saved via the Browse Filter drawer
  const raw = safeStorageGet<unknown>(STORAGE_CUSTOM_REPOS);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      let parsed: NormalizedRepo | null = null;
      if (typeof item === 'string') {
        parsed = parseRepoInput(item);
      } else if (
        item &&
        typeof item === 'object' &&
        typeof (item as { indexUrl?: unknown }).indexUrl === 'string'
      ) {
        parsed = parseRepoInput((item as { indexUrl: string }).indexUrl);
      } else if (
        item &&
        typeof item === 'object' &&
        typeof (item as { baseUrl?: unknown }).baseUrl === 'string'
      ) {
        parsed = parseRepoInput((item as { baseUrl: string }).baseUrl);
      }
      if (parsed && !seen[parsed.baseUrl]) {
        seen[parsed.baseUrl] = true;
        result.push(parsed);
      }
    }
  }
  return result;
}

function saveRepos(repos: NormalizedRepo[]): void {
  safeStorageSet(STORAGE_CUSTOM_REPOS, repos);
  safeStorageSet(SETTING_REPOS, repos.map(r => r.indexUrl).join(', '));
}

function getRepoMode(): string {
  const mode = safeStorageGet<unknown>(SETTING_REPO_MODE);
  if (mode === 'saved' || mode === 'default' || mode === 'use') {
    return mode;
  }
  return 'use';
}

function getSelectedLanguages(): string[] {
  const raw = safeStorageGet<unknown>(SETTING_LANGUAGES);
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim().toLowerCase());
    }
  }
  return out;
}

function getShowIds(): boolean {
  return safeStorageGet<unknown>(SETTING_SHOW_IDS) === true;
}

function getCachedScripts(): Record<string, PrivateCachedEntry> {
  const raw = safeStorageGet<unknown>(STORAGE_CACHED_SCRIPTS);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, PrivateCachedEntry>;
  }
  return {};
}

function buildCacheKey(info: DecodedNovelPath): string {
  return [info.repo, info.kind, info.lang, info.name].join('|');
}

function saveCachedScript(entry: PrivateCachedEntry): void {
  const all = getCachedScripts();
  all[entry.key] = entry;
  safeStorageSet(STORAGE_CACHED_SCRIPTS, all);
}

function clearCachedScripts(): void {
  safeStorageDelete(STORAGE_CACHED_SCRIPTS);
}

function isCacheEnabled(): boolean {
  return safeStorageGet<unknown>(SETTING_CACHE_SCRIPTS) === true;
}

function isSafeSegment(value: string): boolean {
  if (!value || value.indexOf('..') !== -1) {
    return false;
  }
  return /^[A-Za-z0-9._\s()-]+$/.test(value);
}

function rewriteIconUrl(imageURL: string | undefined, repoUrl: string): string {
  const raw = (imageURL || '').trim();
  if (!raw) {
    return '';
  }
  // shosetsuorg.gitlab.io/extensions/icons/* returns HTTP 403; GitLab raw serves 200.
  if (raw.indexOf('https://shosetsuorg.gitlab.io/extensions/icons/') === 0) {
    return (
      repoUrl +
      'icons/' +
      raw.slice('https://shosetsuorg.gitlab.io/extensions/icons/'.length)
    );
  }
  if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) {
    return raw;
  }
  return repoUrl + raw.replace(/^\/+/, '');
}

function readFilterValue(
  filters: Record<string, unknown> | undefined,
  key: string,
  fallback: string,
): string {
  if (!filters || !Object.prototype.hasOwnProperty.call(filters, key)) {
    return fallback;
  }
  const entry = filters[key];
  if (typeof entry === 'string') {
    return entry;
  }
  if (
    entry &&
    typeof entry === 'object' &&
    typeof (entry as { value?: unknown }).value === 'string'
  ) {
    return (entry as { value: string }).value;
  }
  return fallback;
}

function readBoolFilter(
  filters: Record<string, unknown> | undefined,
  key: string,
  fallback: boolean,
): boolean {
  if (!filters || !Object.prototype.hasOwnProperty.call(filters, key)) {
    return fallback;
  }
  const entry = filters[key];
  if (typeof entry === 'boolean') {
    return entry;
  }
  if (
    entry &&
    typeof entry === 'object' &&
    typeof (entry as { value?: unknown }).value === 'boolean'
  ) {
    return (entry as { value: boolean }).value;
  }
  return fallback;
}

function isChallengeBody(status: number, body: string): boolean {
  if (status === 403 || status === 429 || status === 503) {
    if (
      /cf-browser-verification|just a moment|attention required|__cf_chl|captcha/i.test(
        body,
      )
    ) {
      return true;
    }
  }
  return false;
}

async function safeReadText(res: Response): Promise<string> {
  if (typeof res.text === 'function') {
    return await res.text();
  }
  throw new Error('Response body cannot be read as text in this runtime.');
}

async function fetchRepoText(url: string): Promise<string> {
  const res = await fetchApi(url, { headers: HEADERS });
  const body = await safeReadText(res);
  if (isChallengeBody(res.status, body)) {
    throw new Error(
      'Repository blocked automated access (HTTP ' +
        res.status +
        ' challenge). Open ' +
        url +
        ' in WebView to verify.',
    );
  }
  if (!res.ok) {
    throw new Error('Failed to fetch ' + url + ' (HTTP ' + res.status + ').');
  }
  return body;
}

async function getRepoIndex(
  repo: NormalizedRepo,
  bypassCache?: boolean,
): Promise<ShosetsuRepoIndex> {
  const cached = repoCache[repo.indexUrl];
  const now = Date.now();
  if (!bypassCache && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.index;
  }
  const raw = await fetchRepoText(repo.indexUrl);
  let parsed: ShosetsuRepoIndex;
  try {
    parsed = JSON.parse(raw) as ShosetsuRepoIndex;
  } catch {
    throw new Error(
      'Shosetsu repository returned invalid JSON from ' + repo.indexUrl + '.',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'Shosetsu repository index.json is empty or malformed (' +
        repo.indexUrl +
        ').',
    );
  }
  repoCache[repo.indexUrl] = { fetchedAt: now, index: parsed };
  return parsed;
}

function getDefaultRepo(): NormalizedRepo {
  return {
    baseUrl: DEFAULT_REPO_URL,
    indexUrl: DEFAULT_REPO_URL + 'index.json',
  };
}

function encodeNovelPath(info: DecodedNovelPath): string {
  return encodeURIComponent(JSON.stringify(info));
}

function decodeNovelPath(novelPath: string): DecodedNovelPath {
  let decoded: string;
  try {
    decoded = decodeURIComponent(novelPath);
  } catch {
    decoded = novelPath;
  }
  try {
    const obj = JSON.parse(decoded) as Partial<DecodedNovelPath>;
    const repo = normalizeRepoUrl(obj.repo || DEFAULT_REPO_URL);
    const kind = obj.kind === 'lib' ? 'lib' : 'script';
    const lang = obj.lang || 'all';
    const name = obj.name || '';
    if (!isSafeSegment(name) || (kind === 'script' && !isSafeSegment(lang))) {
      throw new Error('Unsafe Shosetsu extension identifier.');
    }
    return { repo, kind, lang, name };
  } catch {
    throw new Error('Invalid Shosetsu directory item path: ' + novelPath);
  }
}

function encodeChapterPath(
  info: DecodedNovelPath,
  view: 'overview' | 'source',
): string {
  return encodeURIComponent(
    JSON.stringify({
      repo: info.repo,
      kind: info.kind,
      lang: info.lang,
      name: info.name,
      view,
    }),
  );
}

function decodeChapterPath(chapterPath: string): {
  info: DecodedNovelPath;
  view: 'overview' | 'source';
} {
  let decoded: string;
  try {
    decoded = decodeURIComponent(chapterPath);
  } catch {
    decoded = chapterPath;
  }
  const obj = JSON.parse(decoded) as Partial<DecodedNovelPath> & {
    view?: string;
  };
  const info = decodeNovelPath(
    encodeNovelPath({
      repo: obj.repo || DEFAULT_REPO_URL,
      kind: obj.kind === 'lib' ? 'lib' : 'script',
      lang: obj.lang || 'all',
      name: obj.name || '',
    }),
  );
  return {
    info,
    view: obj.view === 'source' ? 'source' : 'overview',
  };
}

function parseLuaHeader(source: string): ParsedLuaHeader | null {
  const firstLineEnd = source.indexOf('\n');
  const firstLine = (
    firstLineEnd === -1 ? source : source.slice(0, firstLineEnd)
  ).trim();
  if (firstLine.indexOf('--') !== 0) {
    return null;
  }
  const jsonText = firstLine.slice(2).trim();
  if (jsonText.charAt(0) !== '{') {
    return null;
  }
  try {
    return JSON.parse(jsonText) as ParsedLuaHeader;
  } catch {
    return null;
  }
}

function buildScriptSourceUrl(info: DecodedNovelPath): string {
  if (info.kind === 'lib') {
    return info.repo + 'lib/' + encodeURIComponent(info.name) + '.lua';
  }
  return (
    info.repo +
    'src/' +
    encodeURIComponent(info.lang) +
    '/' +
    encodeURIComponent(info.name) +
    '.lua'
  );
}

function formatLangLabel(lang: string): string {
  const code = (lang || 'all').toLowerCase();
  return LANG_NAMES[code] ? LANG_NAMES[code] + ' (' + code + ')' : code;
}

function formatBytes(len: number): string {
  if (len < 1024) {
    return len + ' B';
  }
  return (len / 1024).toFixed(1) + ' KB';
}

function buildOverviewHtml(
  title: string,
  rows: [string, string][],
  links: [string, string][],
  notice: string,
): string {
  const parts: string[] = [];
  parts.push('<h2>' + escapeHtml(title) + '</h2>');
  parts.push(
    '<p><strong>Read-only directory entry:</strong> ' +
      escapeHtml(notice) +
      '</p>',
  );
  parts.push('<h3>Metadata</h3><ul>');
  for (const row of rows) {
    parts.push(
      '<li><strong>' +
        escapeHtml(row[0]) +
        ':</strong> ' +
        escapeHtml(row[1]) +
        '</li>',
    );
  }
  parts.push('</ul>');
  parts.push('<h3>Links</h3><ul>');
  for (const link of links) {
    const label = escapeHtml(link[0]);
    const href = escapeHtml(link[1]);
    parts.push(
      '<li><strong>' +
        label +
        ':</strong> <a href="' +
        href +
        '">' +
        href +
        '</a></li>',
    );
  }
  parts.push('</ul>');
  return parts.join('\n');
}

function matchesSearch(haystack: string, terms: string[]): boolean {
  const lower = haystack.toLowerCase();
  for (const term of terms) {
    if (lower.indexOf(term) === -1) {
      return false;
    }
  }
  return true;
}

function getActiveRepos(mode: string): NormalizedRepo[] {
  const def = getDefaultRepo();
  if (mode === 'default') {
    return [def];
  }
  const saved = getSavedRepos();
  if (mode === 'saved') {
    return saved;
  }
  const list: NormalizedRepo[] = [];
  const seen: Record<string, boolean> = {};
  for (const r of saved) {
    if (!seen[r.baseUrl]) {
      seen[r.baseUrl] = true;
      list.push(r);
    }
  }
  if (!seen[def.baseUrl]) {
    list.push(def);
  }
  return list;
}

function matchesLanguageSelection(
  lang: string,
  langFilter: string,
  selectedLangs: string[],
): boolean {
  const code = (lang || 'all').toLowerCase();
  if (langFilter !== 'any') {
    return code === langFilter;
  }
  if (selectedLangs.length === 0) {
    return true;
  }
  return selectedLangs.indexOf(code) !== -1;
}

class ShosetsuRepoDirectory implements Plugin.PluginBase {
  id = 'shosetsu';
  name = 'Shosetsu Repo Directory';
  icon = 'src/multi/shosetsu/icon.png';
  site = SITE_URL;
  version = '1.2.0';

  pluginSettings = {
    repositories: {
      type: 'Text',
      label: 'Repositories (URLs separated by comma or space)',
      value: '',
    },
    repoMode: {
      type: 'Select',
      label: 'Select repositories',
      value: 'use',
      options: [
        { label: 'Default + Saved Repos', value: 'use' },
        { label: 'Saved Repos Only', value: 'saved' },
        { label: 'Default Repo Only', value: 'default' },
      ],
    },
    languages: {
      type: 'CheckboxGroup',
      label: 'Filter by language (empty = all)',
      value: [],
      options: [
        { label: 'Multi (all)', value: 'all' },
        { label: 'English (en)', value: 'en' },
        { label: 'Japanese (ja)', value: 'ja' },
        { label: 'Russian (ru)', value: 'ru' },
        { label: 'French (fr)', value: 'fr' },
        { label: 'Spanish (es)', value: 'es' },
        { label: 'Portuguese (pt)', value: 'pt' },
        { label: 'Arabic (ar)', value: 'ar' },
      ],
    },
    showIds: {
      type: 'Switch',
      label: 'Show extension IDs on the list',
      value: false,
    },
    cacheScripts: {
      type: 'Switch',
      label: 'Save viewed .lua scripts privately (in-app cache)',
      value: false,
    },
  } satisfies Plugin.PluginSettings;

  filters = {
    customRepo: {
      type: FilterTypes.TextInput,
      label: 'Add / Custom Repo URL(s) (saved privately)',
      value: '',
    },
    repoAction: {
      type: FilterTypes.Picker,
      label: 'Manage Repositories',
      value: 'use',
      options: [
        { label: 'Use Default + Saved Repos', value: 'use' },
        { label: 'Use Saved Repos Only', value: 'saved' },
        { label: 'Remove Entered Repo URL(s)', value: 'remove' },
        { label: 'Clear All Saved Repos', value: 'clear' },
        { label: 'Clear Private Script Cache', value: 'clearCache' },
      ],
    },
    entryType: {
      type: FilterTypes.Picker,
      label: 'Entry Type',
      value: 'scripts',
      options: [
        { label: 'Extensions (.lua)', value: 'scripts' },
        { label: 'Libraries (lib/*.lua)', value: 'libraries' },
        { label: 'All Entries', value: 'all' },
        { label: 'Private Saved (Cached .lua)', value: 'cached' },
      ],
    },
    lang: {
      type: FilterTypes.Picker,
      label: 'Language',
      value: 'any',
      options: [
        { label: 'All Languages', value: 'any' },
        { label: 'Multi (all)', value: 'all' },
        { label: 'English (en)', value: 'en' },
        { label: 'Japanese (ja)', value: 'ja' },
        { label: 'Russian (ru)', value: 'ru' },
        { label: 'French (fr)', value: 'fr' },
        { label: 'Spanish (es)', value: 'es' },
        { label: 'Portuguese (pt)', value: 'pt' },
        { label: 'Arabic (ar)', value: 'ar' },
      ],
    },
    cacheScripts: {
      type: FilterTypes.Switch,
      label: 'Save Viewed Scripts Privately (in-app cache)',
      value: false,
    },
  } satisfies Filters;

  private buildListItems(
    index: ShosetsuRepoIndex,
    repoUrl: string,
    entryType: string,
    langFilter: string,
    selectedLangs: string[],
    showIds: boolean,
    isCustomRepo: boolean,
  ): Plugin.NovelItem[] {
    const items: Plugin.NovelItem[] = [];
    const scripts = index.scripts || [];
    const libs = index.libraries || [];
    const repoTag = isCustomRepo ? ' [CUSTOM]' : '';

    if (entryType === 'scripts' || entryType === 'all') {
      for (const s of scripts) {
        const fileName = (s.fileName || s.name || '').trim();
        const lang = (s.lang || 'all').trim();
        if (!fileName || !isSafeSegment(fileName) || !isSafeSegment(lang)) {
          continue;
        }
        if (!matchesLanguageSelection(lang, langFilter, selectedLangs)) {
          continue;
        }
        const label = (s.name || fileName).trim();
        const suffix = lang ? ' [' + lang.toUpperCase() + ']' : '';
        const idTag =
          showIds && s.id !== undefined ? ' (#' + String(s.id) + ')' : '';
        items.push({
          name: label + suffix + idTag + repoTag,
          path: encodeNovelPath({
            repo: repoUrl,
            kind: 'script',
            lang,
            name: fileName,
          }),
          cover: rewriteIconUrl(s.imageURL, repoUrl) || undefined,
        });
      }
    }

    if (entryType === 'libraries' || entryType === 'all') {
      for (const lib of libs) {
        const libName = (lib.name || '').trim();
        if (!libName || !isSafeSegment(libName)) {
          continue;
        }
        if (
          entryType === 'all' &&
          (langFilter !== 'any' || selectedLangs.length > 0)
        ) {
          continue;
        }
        items.push({
          name: '[LIB] ' + libName + (lib.ver ? ' v' + lib.ver : '') + repoTag,
          path: encodeNovelPath({
            repo: repoUrl,
            kind: 'lib',
            lang: 'lib',
            name: libName,
          }),
        });
      }
    }

    return items;
  }

  private buildCachedListItems(
    langFilter: string,
    selectedLangs: string[],
  ): Plugin.NovelItem[] {
    const cached = getCachedScripts();
    const keys = Object.keys(cached);
    const items: Plugin.NovelItem[] = [];
    for (const k of keys) {
      const entry = cached[k];
      if (!entry || !entry.name) {
        continue;
      }
      if (
        entry.kind === 'script' &&
        !matchesLanguageSelection(entry.lang, langFilter, selectedLangs)
      ) {
        continue;
      }
      const label =
        entry.kind === 'lib'
          ? '[LIB] ' + entry.displayName + (entry.ver ? ' v' + entry.ver : '')
          : entry.displayName + ' [' + entry.lang.toUpperCase() + ']';
      items.push({
        name: label + ' [SAVED]',
        path: encodeNovelPath({
          repo: entry.repo,
          kind: entry.kind,
          lang: entry.lang,
          name: entry.name,
        }),
        cover: entry.cover || undefined,
      });
    }
    items.sort(function (a, b) {
      const la = a.name.toLowerCase();
      const lb = b.name.toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
      return 0;
    });
    return items;
  }

  private async handleRepoAction(
    rawCustomRepo: string,
    repoAction: string,
    persistMode: boolean,
  ): Promise<string> {
    if (repoAction === 'clearCache') {
      clearCachedScripts();
      return getRepoMode();
    }
    if (repoAction === 'clear') {
      saveRepos([]);
      safeStorageSet(SETTING_REPO_MODE, 'use');
      return 'use';
    }
    const tokens = splitRepoInputs(rawCustomRepo);
    if (repoAction === 'remove') {
      if (tokens.length === 0) {
        throw new Error(
          'Enter the repository URL to remove in "Add / Custom Repo URL(s)".',
        );
      }
      const toRemove: Record<string, boolean> = {};
      for (const tok of tokens) {
        const parsed = parseRepoInput(tok);
        if (parsed) {
          toRemove[parsed.baseUrl] = true;
        }
      }
      const remaining = getSavedRepos().filter(r => !toRemove[r.baseUrl]);
      saveRepos(remaining);
      return remaining.length > 0 ? getRepoMode() : 'use';
    }

    if (tokens.length > 0) {
      const existing = getSavedRepos();
      const byBase: Record<string, NormalizedRepo> = {};
      for (const r of existing) {
        byBase[r.baseUrl] = r;
      }
      const updated = existing.slice();
      for (const tok of tokens) {
        const parsed = parseRepoInput(tok);
        if (!parsed) {
          throw new Error(
            'Invalid Shosetsu repository URL "' +
              tok +
              '". Use an https:// URL pointing to the repo folder or index.json.',
          );
        }
        // Validate the newly entered repo immediately before saving it privately.
        await getRepoIndex(parsed, true);
        if (!byBase[parsed.baseUrl]) {
          byBase[parsed.baseUrl] = parsed;
          updated.unshift(parsed);
        } else {
          byBase[parsed.baseUrl].indexUrl = parsed.indexUrl;
        }
      }
      saveRepos(updated);
    }

    if (persistMode) {
      const nextMode =
        repoAction === 'saved' || repoAction === 'default' ? repoAction : 'use';
      safeStorageSet(SETTING_REPO_MODE, nextMode);
      return nextMode;
    }
    return getRepoMode();
  }

  async popularNovels(
    pageNo: number,
    options?: Partial<Plugin.PopularNovelsOptions<Filters>>,
  ): Promise<Plugin.NovelItem[]> {
    const safePage = pageNo > 0 ? pageNo : 1;
    const rawFilters =
      options && options.filters
        ? (options.filters as unknown as Record<string, unknown>)
        : undefined;
    const hasRepoAction = Boolean(
      rawFilters &&
      Object.prototype.hasOwnProperty.call(rawFilters, 'repoAction'),
    );
    const customRepoRaw = readFilterValue(rawFilters, 'customRepo', '');
    const repoAction = hasRepoAction
      ? readFilterValue(rawFilters, 'repoAction', 'use')
      : getRepoMode();
    const entryType = readFilterValue(rawFilters, 'entryType', 'scripts');
    const langFilter = readFilterValue(rawFilters, 'lang', 'any').toLowerCase();
    const selectedLangs = getSelectedLanguages();
    const showIds = getShowIds();
    if (
      rawFilters &&
      Object.prototype.hasOwnProperty.call(rawFilters, 'cacheScripts')
    ) {
      safeStorageSet(
        SETTING_CACHE_SCRIPTS,
        readBoolFilter(rawFilters, 'cacheScripts', false),
      );
    }

    const mode = await this.handleRepoAction(
      customRepoRaw,
      repoAction,
      hasRepoAction,
    );

    if (entryType === 'cached') {
      const cachedItems = this.buildCachedListItems(langFilter, selectedLangs);
      const start = (safePage - 1) * PAGE_SIZE;
      return cachedItems.slice(start, start + PAGE_SIZE);
    }

    const repos = getActiveRepos(mode);
    if (repos.length === 0) {
      throw new Error(
        'No custom Shosetsu repositories are saved yet. Add a repo URL in Plugin Settings → Repositories (or paste it into "Add / Custom Repo URL(s)" in Filters).',
      );
    }

    const items: Plugin.NovelItem[] = [];
    const seenKeys: Record<string, boolean> = {};
    let loadedAny = false;
    let lastError: Error | undefined;

    for (const repo of repos) {
      try {
        const index = await getRepoIndex(repo);
        loadedAny = true;
        const isCustom = repo.baseUrl !== DEFAULT_REPO_URL;
        const repoItems = this.buildListItems(
          index,
          repo.baseUrl,
          entryType,
          langFilter,
          selectedLangs,
          showIds,
          isCustom,
        );
        for (const item of repoItems) {
          if (!seenKeys[item.path]) {
            seenKeys[item.path] = true;
            items.push(item);
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!loadedAny && lastError) {
      throw lastError;
    }

    const showLatest = Boolean(options && options.showLatestNovels);
    if (!showLatest) {
      items.sort(function (a, b) {
        const la = a.name.toLowerCase();
        const lb = b.name.toLowerCase();
        if (la < lb) return -1;
        if (la > lb) return 1;
        return 0;
      });
    }

    const start = (safePage - 1) * PAGE_SIZE;
    return items.slice(start, start + PAGE_SIZE);
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const safePage = pageNo > 0 ? pageNo : 1;
    const query = (searchTerm || '').trim().toLowerCase();
    const terms = query ? query.split(/\s+/).filter(Boolean) : [];
    const mode = getRepoMode();
    const repos = getActiveRepos(mode);
    const activeRepos = repos.length > 0 ? repos : [getDefaultRepo()];
    const results: Plugin.NovelItem[] = [];
    const seenKeys: Record<string, boolean> = {};
    let loadedAny = false;
    let lastError: Error | undefined;

    for (const repo of activeRepos) {
      try {
        const index = await getRepoIndex(repo);
        loadedAny = true;
        const isCustom = repo.baseUrl !== DEFAULT_REPO_URL;
        const repoTag = isCustom ? ' [CUSTOM]' : '';

        for (const s of index.scripts || []) {
          const fileName = (s.fileName || s.name || '').trim();
          const lang = (s.lang || 'all').trim();
          if (!fileName || !isSafeSegment(fileName) || !isSafeSegment(lang)) {
            continue;
          }
          const haystack = [
            s.name || '',
            fileName,
            lang,
            '[' + lang + ']',
            LANG_NAMES[lang.toLowerCase()] || '',
            String(s.id || ''),
            s.ver || '',
            s.type || '',
            repo.baseUrl,
            isCustom ? 'custom [custom]' : '',
          ].join(' ');
          if (terms.length === 0 || matchesSearch(haystack, terms)) {
            const path = encodeNovelPath({
              repo: repo.baseUrl,
              kind: 'script',
              lang,
              name: fileName,
            });
            if (!seenKeys[path]) {
              seenKeys[path] = true;
              results.push({
                name:
                  (s.name || fileName) +
                  ' [' +
                  lang.toUpperCase() +
                  ']' +
                  repoTag,
                path,
                cover: rewriteIconUrl(s.imageURL, repo.baseUrl) || undefined,
              });
            }
          }
        }

        for (const lib of index.libraries || []) {
          const libName = (lib.name || '').trim();
          if (!libName || !isSafeSegment(libName)) {
            continue;
          }
          const haystack = [
            'library',
            'lib',
            '[lib]',
            libName,
            lib.ver || '',
            lib.ver ? 'v' + lib.ver : '',
            repo.baseUrl,
          ].join(' ');
          if (terms.length === 0 || matchesSearch(haystack, terms)) {
            const path = encodeNovelPath({
              repo: repo.baseUrl,
              kind: 'lib',
              lang: 'lib',
              name: libName,
            });
            if (!seenKeys[path]) {
              seenKeys[path] = true;
              results.push({
                name:
                  '[LIB] ' +
                  libName +
                  (lib.ver ? ' v' + lib.ver : '') +
                  repoTag,
                path,
              });
            }
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!loadedAny && lastError) {
      throw lastError;
    }

    results.sort(function (a, b) {
      const la = a.name.toLowerCase();
      const lb = b.name.toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
      return 0;
    });

    const start = (safePage - 1) * PAGE_SIZE;
    return results.slice(start, start + PAGE_SIZE);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const info = decodeNovelPath(novelPath);
    const savedRepos = getSavedRepos();
    const indexUrl = getRepoIndexUrl(info.repo, savedRepos);
    const cachedEntry = getCachedScripts()[buildCacheKey(info)];
    let index: ShosetsuRepoIndex | undefined;

    try {
      index = await getRepoIndex({ baseUrl: info.repo, indexUrl });
    } catch (err) {
      if (!cachedEntry) {
        throw err;
      }
    }

    if (info.kind === 'lib') {
      const libs = index ? index.libraries || [] : [];
      let lib: ShosetsuLibrary | undefined;
      for (const item of libs) {
        if ((item.name || '').trim() === info.name) {
          lib = item;
          break;
        }
      }
      if (!lib && !cachedEntry) {
        throw new Error(
          'Shosetsu library "' + info.name + '" was not found in index.json.',
        );
      }
      const ver = (lib && lib.ver) || (cachedEntry && cachedEntry.ver) || '?';
      const extraInfo: { label: string; value: string }[] = [
        { label: 'Type', value: 'Lua Library' },
        { label: 'Version', value: ver },
        { label: 'Repository', value: info.repo },
        {
          label: 'Private Cache',
          value: cachedEntry
            ? 'Saved (' + formatBytes(cachedEntry.content.length) + ')'
            : 'Not cached',
        },
      ];
      if (lib && lib.hash) {
        extraInfo.push({ label: 'SHA-256', value: lib.hash });
      }
      return {
        path: novelPath,
        name: '[LIB] ' + ((lib && lib.name) || info.name),
        genres: 'Lua Library,Shosetsu',
        status: NovelStatus.Completed,
        summary:
          'Shared Shosetsu Lua library "' +
          info.name +
          '" (v' +
          ver +
          ') from ' +
          info.repo +
          '.\n\nSaved repositories and cached scripts stay strictly inside LNReader private plugin storage (never installed on Android). LNReader cannot execute Lua extensions or dynamically register sources.',
        info: extraInfo,
        chapters: [
          {
            name: 'Overview & Links',
            path: encodeChapterPath(info, 'overview'),
            chapterNumber: 1,
          },
          {
            name: 'Library Source (.lua)',
            path: encodeChapterPath(info, 'source'),
            chapterNumber: 2,
          },
        ],
      };
    }

    const scripts = index ? index.scripts || [] : [];
    let script: ShosetsuScript | undefined;
    for (const s of scripts) {
      if (
        (s.fileName || s.name || '').trim() === info.name &&
        (s.lang || 'all').trim() === info.lang
      ) {
        script = s;
        break;
      }
    }
    if (!script && !cachedEntry) {
      throw new Error(
        'Shosetsu extension "' +
          info.name +
          '" (' +
          info.lang +
          ') was not found in index.json.',
      );
    }

    const displayName = (
      (script && script.name) ||
      (cachedEntry && cachedEntry.displayName) ||
      info.name
    ).trim();
    const ver =
      (script && script.ver) || (cachedEntry && cachedEntry.ver) || '?';
    const cover =
      (script && rewriteIconUrl(script.imageURL, info.repo)) ||
      (cachedEntry && cachedEntry.cover) ||
      '';

    const extraInfo: { label: string; value: string }[] = [
      {
        label: 'ID',
        value: script && script.id !== undefined ? String(script.id) : '?',
      },
      { label: 'Language', value: formatLangLabel(info.lang) },
      { label: 'Version', value: ver },
      { label: 'Library Ver', value: (script && script.libVer) || 'Unknown' },
      { label: 'Type', value: (script && script.type) || 'LuaScript' },
      { label: 'Repository', value: info.repo },
      {
        label: 'Private Cache',
        value: cachedEntry
          ? 'Saved (' + formatBytes(cachedEntry.content.length) + ')'
          : 'Not cached',
      },
    ];
    if (script && script.md5) {
      extraInfo.push({ label: 'MD5', value: script.md5 });
    }

    return {
      path: novelPath,
      name: displayName,
      cover: cover || undefined,
      genres: [
        'Shosetsu',
        formatLangLabel(info.lang),
        (script && script.type) || 'LuaScript',
      ].join(','),
      status: NovelStatus.Completed,
      summary:
        displayName +
        ' v' +
        ver +
        ' (' +
        formatLangLabel(info.lang) +
        ') from ' +
        info.repo +
        '.\n\nCustom repositories and cached .lua scripts are stored privately inside LNReader plugin storage (nothing is installed on the Android device). Unlike Tsundoku (which embeds LuaJ / kotlin-lib), LNReader cannot execute Lua extensions or register multiple dynamic sources.',
      info: extraInfo,
      chapters: [
        {
          name: 'Overview & Links',
          path: encodeChapterPath(info, 'overview'),
          chapterNumber: 1,
        },
        {
          name: 'Source Code (.lua)',
          path: encodeChapterPath(info, 'source'),
          chapterNumber: 2,
        },
      ],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const decoded = decodeChapterPath(chapterPath);
    const info = decoded.info;
    const savedRepos = getSavedRepos();
    const indexUrl = getRepoIndexUrl(info.repo, savedRepos);
    const cacheKey = buildCacheKey(info);
    const cachedEntry = getCachedScripts()[cacheKey];
    const scriptUrl = buildScriptSourceUrl(info);

    let index: ShosetsuRepoIndex | undefined;
    try {
      index = await getRepoIndex({ baseUrl: info.repo, indexUrl });
    } catch (err) {
      if (!cachedEntry) {
        throw err;
      }
    }

    if (decoded.view === 'source') {
      let targetUrl = scriptUrl;
      let displayName = info.name;
      let ver = '';
      let cover = '';

      if (info.kind === 'lib' && index) {
        for (const item of index.libraries || []) {
          if ((item.name || '').trim() === info.name) {
            if (item.url) {
              targetUrl = item.url;
            }
            ver = item.ver || '';
            break;
          }
        }
      } else if (info.kind === 'script' && index) {
        for (const s of index.scripts || []) {
          if (
            (s.fileName || s.name || '').trim() === info.name &&
            (s.lang || 'all').trim() === info.lang
          ) {
            displayName = (s.name || info.name).trim();
            ver = s.ver || '';
            cover = rewriteIconUrl(s.imageURL, info.repo);
            break;
          }
        }
      }

      let source: string;
      let fromCache = false;
      try {
        source = await fetchRepoText(targetUrl);
        if (isCacheEnabled()) {
          saveCachedScript({
            key: cacheKey,
            repo: info.repo,
            kind: info.kind,
            lang: info.lang,
            name: info.name,
            displayName,
            ver,
            cover,
            sourceUrl: targetUrl,
            savedAt: new Date().toISOString(),
            content: source,
          });
        }
      } catch (err) {
        if (cachedEntry) {
          source = cachedEntry.content;
          targetUrl = cachedEntry.sourceUrl || targetUrl;
          fromCache = true;
        } else {
          throw err;
        }
      }

      const header = parseLuaHeader(source);
      const parts: string[] = [];
      parts.push('<h2>' + escapeHtml(info.name + '.lua') + '</h2>');
      parts.push(
        '<p><strong>Source URL:</strong> <a href="' +
          escapeHtml(targetUrl) +
          '">' +
          escapeHtml(targetUrl) +
          '</a></p>',
      );
      if (fromCache) {
        parts.push(
          '<p><em>Loaded from LNReader private plugin cache (' +
            escapeHtml(cachedEntry ? cachedEntry.savedAt : '') +
            ').</em></p>',
        );
      } else if (isCacheEnabled()) {
        parts.push(
          '<p><em>Saved privately inside LNReader plugin storage (' +
            escapeHtml(formatBytes(source.length)) +
            ', not installed on device).</em></p>',
        );
      }
      if (header) {
        parts.push('<ul>');
        if (header.author) {
          parts.push(
            '<li><strong>Author:</strong> ' +
              escapeHtml(String(header.author)) +
              '</li>',
          );
        }
        if (header.ver) {
          parts.push(
            '<li><strong>Version:</strong> ' +
              escapeHtml(String(header.ver)) +
              '</li>',
          );
        }
        if (header.libVer) {
          parts.push(
            '<li><strong>libVer:</strong> ' +
              escapeHtml(String(header.libVer)) +
              '</li>',
          );
        }
        if (header.dep && header.dep.length > 0) {
          parts.push(
            '<li><strong>Dependencies:</strong> ' +
              escapeHtml(header.dep.join(', ')) +
              '</li>',
          );
        }
        parts.push('</ul>');
      }
      parts.push(
        '<pre style="white-space: pre-wrap; word-break: break-word;"><code>' +
          escapeHtml(source) +
          '</code></pre>',
      );
      return parts.join('\n');
    }

    if (info.kind === 'lib') {
      let lib: ShosetsuLibrary | undefined;
      if (index) {
        for (const item of index.libraries || []) {
          if ((item.name || '').trim() === info.name) {
            lib = item;
            break;
          }
        }
      }
      if (!lib && !cachedEntry) {
        throw new Error('Shosetsu library "' + info.name + '" not found.');
      }
      const libUrl =
        (lib && lib.url) || (cachedEntry && cachedEntry.sourceUrl) || scriptUrl;
      return buildOverviewHtml(
        'Shosetsu Library: ' + ((lib && lib.name) || info.name),
        [
          ['Name', (lib && lib.name) || info.name],
          [
            'Version',
            (lib && lib.ver) || (cachedEntry && cachedEntry.ver) || 'Unknown',
          ],
          ['SHA-256', (lib && lib.hash) || 'None'],
          ['Repository', info.repo],
          [
            'Private Cache',
            cachedEntry
              ? 'Saved in LNReader (' +
                formatBytes(cachedEntry.content.length) +
                ')'
              : 'Not cached',
          ],
        ],
        [
          ['Library File (.lua)', libUrl],
          ['Repository Index', indexUrl],
          [
            'Shosetsu Docs',
            'https://shosetsu.app/help/guides/repositories.html',
          ],
        ],
        'Repositories and cached scripts stay inside LNReader private plugin storage. LNReader cannot execute Lua libraries inside its JS sandbox.',
      );
    }

    let script: ShosetsuScript | undefined;
    if (index) {
      for (const s of index.scripts || []) {
        if (
          (s.fileName || s.name || '').trim() === info.name &&
          (s.lang || 'all').trim() === info.lang
        ) {
          script = s;
          break;
        }
      }
    }
    if (!script && !cachedEntry) {
      throw new Error(
        'Shosetsu extension "' + info.name + '" (' + info.lang + ') not found.',
      );
    }
    const iconUrl =
      (script && rewriteIconUrl(script.imageURL, info.repo)) ||
      (cachedEntry && cachedEntry.cover) ||
      '';
    const links: [string, string][] = [
      ['Lua Script (.lua)', scriptUrl],
      ['Repository Index', indexUrl],
    ];
    if (iconUrl) {
      links.push(['Icon', iconUrl]);
    }
    links.push([
      'Shosetsu Repositories Guide',
      'https://shosetsu.app/help/guides/repositories.html',
    ]);
    return buildOverviewHtml(
      ((script && script.name) ||
        (cachedEntry && cachedEntry.displayName) ||
        info.name) + ' (Shosetsu)',
      [
        [
          'Name',
          (script && script.name) ||
            (cachedEntry && cachedEntry.displayName) ||
            info.name,
        ],
        ['File Name', info.name + '.lua'],
        [
          'ID',
          script && script.id !== undefined ? String(script.id) : 'Unknown',
        ],
        ['Language', formatLangLabel(info.lang)],
        [
          'Version',
          (script && script.ver) ||
            (cachedEntry && cachedEntry.ver) ||
            'Unknown',
        ],
        ['Library Version', (script && script.libVer) || 'Unknown'],
        ['Type', (script && script.type) || 'LuaScript'],
        ['MD5', (script && script.md5) || 'None'],
        ['Repository', info.repo],
        [
          'Private Cache',
          cachedEntry
            ? 'Saved in LNReader (' +
              formatBytes(cachedEntry.content.length) +
              ')'
            : 'Not cached (enable "Save Viewed Scripts Privately" filter)',
        ],
      ],
      links,
      'Custom repositories and cached .lua scripts stay strictly inside LNReader private plugin storage (no Android app install). LNReader cannot execute Lua extensions or register multiple dynamic sources.',
    );
  }

  resolveUrl(path: string, isNovel?: boolean): string {
    try {
      if (isNovel) {
        return buildScriptSourceUrl(decodeNovelPath(path));
      }
      return buildScriptSourceUrl(decodeChapterPath(path).info);
    } catch {
      return DEFAULT_REPO_URL + 'index.json';
    }
  }
}

export default new ShosetsuRepoDirectory();
