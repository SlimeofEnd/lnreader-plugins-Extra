import { fetchApi } from '@libs/fetch';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { storage } from '@libs/storage';
import { Plugin } from '@/types/plugin';

const DEFAULT_REPO_URL =
  'https://raw.githubusercontent.com/IReaderorg/IReader-extensions/repov2/';
const GITHUB_REPO_URL = 'https://github.com/IReaderorg/IReader-extensions';
const PAGE_SIZE = 24;
const CACHE_TTL_MS = 5 * 60 * 1000;

// Legacy array key migrated only if SETTING_REPOS has never been written.
const STORAGE_CUSTOM_REPOS = 'custom_repos_v1';
const STORAGE_SAVED_ENTRIES = 'saved_entries_v1';

// Native LNReader Plugin Details -> Settings keys (read/written by host UI via Storage(pluginId))
const SETTING_REPOS = 'repositories';
const SETTING_REPO_MODE = 'repoMode';
const SETTING_LANGUAGES = 'languages';
const SETTING_NSFW_FILTER = 'nsfwFilter';
const SETTING_SAVE_ENTRIES = 'saveEntries';

const ERROR_PATH_PREFIX = 'error:';

const HEADERS = {
  Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
};

const LANG_NAMES: Record<string, string> = {
  ar: 'Arabic',
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  in: 'Indonesian',
  jp: 'Japanese',
  multi: 'Multi',
  pt: 'Portuguese',
  ru: 'Russian',
  tu: 'Turkish',
  uk: 'Ukrainian',
  zh: 'Chinese',
};

type IReaderExtension = {
  pkg?: string;
  apk?: string;
  name?: string;
  id?: number | string;
  lang?: string;
  code?: number;
  version?: string;
  description?: string;
  nsfw?: boolean;
  sourceDir?: string;
  assetsDir?: string;
};

type NormalizedRepo = {
  baseUrl: string;
  indexUrl: string;
  rawUrl?: string;
};

type CachedIReaderRepo = {
  fetchedAt: number;
  resolved: NormalizedRepo;
  items: IReaderExtension[];
};

type SavedEntry = {
  key: string;
  repo: string;
  savedAt: string;
  ext: IReaderExtension;
};

const repoCache: Record<string, CachedIReaderRepo> = {};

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

function stripWrappingChars(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/^[<"'`]+/, '')
    .replace(/[>"'`,;]+$/, '')
    .trim();
}

function ensureTrailingSlash(url: string): string {
  return url.charAt(url.length - 1) === '/' ? url : url + '/';
}

function buildIndexCandidates(raw: string): NormalizedRepo[] {
  const cleanedInput = stripWrappingChars(raw);
  if (!cleanedInput || !/^https?:\/\//i.test(cleanedInput)) {
    return [];
  }
  const clean = cleanedInput.replace(/[?#].*$/, '').replace(/\.git$/i, '');
  const candidates: NormalizedRepo[] = [];
  const seen: Record<string, boolean> = {};

  function pushPair(baseUrl: string, explicitIndex?: string): void {
    const base = ensureTrailingSlash(baseUrl);
    if (explicitIndex) {
      if (!seen[explicitIndex]) {
        seen[explicitIndex] = true;
        candidates.push({ baseUrl: base, indexUrl: explicitIndex });
      }
      return;
    }
    const minIdx = base + 'index.min.json';
    const idx = base + 'index.json';
    if (!seen[idx]) {
      seen[idx] = true;
      candidates.push({ baseUrl: base, indexUrl: idx });
    }
    if (!seen[minIdx]) {
      seen[minIdx] = true;
      candidates.push({ baseUrl: base, indexUrl: minIdx });
    }
  }

  // GitHub blob URL -> raw.githubusercontent.com
  const ghBlob = clean.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i,
  );
  if (ghBlob) {
    const rawUrl =
      'https://raw.githubusercontent.com/' +
      ghBlob[1] +
      '/' +
      ghBlob[2] +
      '/' +
      ghBlob[3] +
      '/' +
      ghBlob[4];
    if (/\/index(?:\.min)?\.json$/i.test(rawUrl)) {
      pushPair(rawUrl.slice(0, rawUrl.lastIndexOf('/') + 1), rawUrl);
    } else {
      pushPair(rawUrl);
    }
    return candidates;
  }

  // GitHub tree URL -> raw.githubusercontent.com
  const ghTree = clean.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)(?:\/(.*))?$/i,
  );
  if (ghTree) {
    const sub = ghTree[4] ? ghTree[4].replace(/^\/+|\/+$/g, '') + '/' : '';
    pushPair(
      'https://raw.githubusercontent.com/' +
        ghTree[1] +
        '/' +
        ghTree[2] +
        '/' +
        ghTree[3] +
        '/' +
        sub,
    );
    return candidates;
  }

  // Bare GitHub repo URL -> try common IReader branches
  const ghRepo = clean.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/i);
  if (ghRepo) {
    const branches = ['repov2', 'repo', 'main', 'master'];
    for (const branch of branches) {
      pushPair(
        'https://raw.githubusercontent.com/' +
          ghRepo[1] +
          '/' +
          ghRepo[2] +
          '/' +
          branch +
          '/',
      );
    }
    return candidates;
  }

  // GitLab blob/tree/repo URLs
  const glBlob = clean.match(
    /^https?:\/\/gitlab\.com\/(.+?)\/-\/blob\/([^/]+)\/(.+)$/i,
  );
  if (glBlob) {
    const rawUrl =
      'https://gitlab.com/' +
      glBlob[1] +
      '/-/raw/' +
      glBlob[2] +
      '/' +
      glBlob[3];
    if (/\/index(?:\.min)?\.json$/i.test(rawUrl)) {
      pushPair(rawUrl.slice(0, rawUrl.lastIndexOf('/') + 1), rawUrl);
    } else {
      pushPair(rawUrl);
    }
    return candidates;
  }

  const glTree = clean.match(
    /^https?:\/\/gitlab\.com\/(.+?)\/-\/tree\/([^/]+)(?:\/(.*))?$/i,
  );
  if (glTree) {
    const sub = glTree[3] ? glTree[3].replace(/^\/+|\/+$/g, '') + '/' : '';
    pushPair(
      'https://gitlab.com/' + glTree[1] + '/-/raw/' + glTree[2] + '/' + sub,
    );
    return candidates;
  }

  if (/\/index(?:\.min)?\.json$/i.test(clean)) {
    const slash = clean.lastIndexOf('/');
    pushPair(clean.slice(0, slash + 1), clean);
    return candidates;
  }

  pushPair(clean);
  return candidates;
}

function parseRepoInput(raw: string): NormalizedRepo | null {
  const candidates = buildIndexCandidates(raw);
  if (candidates.length === 0) {
    return null;
  }
  return {
    baseUrl: candidates[0].baseUrl,
    indexUrl: candidates[0].indexUrl,
    rawUrl: stripWrappingChars(raw),
  };
}

function splitRepoInputs(raw: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return [];
  }
  return trimmed
    .split(/[\s,;]+/)
    .map(stripWrappingChars)
    .filter(Boolean);
}

function normalizeRepoUrl(url: string): string {
  const parsed = parseRepoInput(url);
  return parsed ? parsed.baseUrl : DEFAULT_REPO_URL;
}

function getDefaultRepo(): NormalizedRepo {
  return {
    baseUrl: DEFAULT_REPO_URL,
    indexUrl: DEFAULT_REPO_URL + 'index.json',
  };
}

function getSavedRepos(): NormalizedRepo[] {
  const result: NormalizedRepo[] = [];
  const seen: Record<string, boolean> = {};

  // Single source of truth: SETTING_REPOS if it has ever been set (even to '').
  const settingRaw = safeStorageGet<unknown>(SETTING_REPOS);
  if (typeof settingRaw === 'string') {
    for (const tok of splitRepoInputs(settingRaw)) {
      const parsed = parseRepoInput(tok);
      if (parsed && !seen[parsed.baseUrl]) {
        seen[parsed.baseUrl] = true;
        result.push(parsed);
      }
    }
    return result;
  }

  // Legacy migration fallback when SETTING_REPOS has never been saved yet.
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

function getDefaultNsfwFilter(): string {
  const val = safeStorageGet<unknown>(SETTING_NSFW_FILTER);
  if (val === 'sfw' || val === 'nsfw' || val === 'all') {
    return val;
  }
  return 'all';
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

function getSavedEntries(): Record<string, SavedEntry> {
  const raw = safeStorageGet<unknown>(STORAGE_SAVED_ENTRIES);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, SavedEntry>;
  }
  return {};
}

function buildEntryKey(repoUrl: string, pkg: string): string {
  return repoUrl + '|' + pkg;
}

function saveEntry(repoUrl: string, ext: IReaderExtension): void {
  const pkg = (ext.pkg || '').trim();
  if (!pkg) {
    return;
  }
  const key = buildEntryKey(repoUrl, pkg);
  const all = getSavedEntries();
  all[key] = {
    key,
    repo: repoUrl,
    savedAt: new Date().toISOString(),
    ext,
  };
  safeStorageSet(STORAGE_SAVED_ENTRIES, all);
}

function clearSavedEntries(): void {
  safeStorageDelete(STORAGE_SAVED_ENTRIES);
}

function isSaveEnabled(): boolean {
  return safeStorageGet<unknown>(SETTING_SAVE_ENTRIES) === true;
}

function isSafeFilename(value: string): boolean {
  if (!value || value.indexOf('..') !== -1 || value.indexOf('/') !== -1) {
    return false;
  }
  return /^[A-Za-z0-9._-]+$/.test(value);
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

async function fetchAndParseIReaderIndex(
  candidate: NormalizedRepo,
): Promise<IReaderExtension[]> {
  const res = await fetchApi(candidate.indexUrl, { headers: HEADERS });
  const body = await safeReadText(res);
  if (isChallengeBody(res.status, body)) {
    throw new Error(
      'IReader repository blocked automated access (HTTP ' +
        res.status +
        ' challenge). Open ' +
        candidate.indexUrl +
        ' in WebView to verify.',
    );
  }
  if (!res.ok) {
    throw new Error(
      'Failed to fetch IReader repository ' +
        candidate.indexUrl +
        ' (HTTP ' +
        res.status +
        ').',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(
      'IReader repository returned invalid JSON from ' +
        candidate.indexUrl +
        '.',
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      'IReader repository index.json is not an array (' +
        candidate.indexUrl +
        ').',
    );
  }
  return parsed as IReaderExtension[];
}

async function getRepoExtensions(
  repo: NormalizedRepo,
  bypassCache?: boolean,
): Promise<{ items: IReaderExtension[]; resolved: NormalizedRepo }> {
  const cacheKey = repo.rawUrl || repo.indexUrl;
  const cached = repoCache[cacheKey];
  const now = Date.now();
  if (!bypassCache && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return { items: cached.items, resolved: cached.resolved };
  }

  const candidates = buildIndexCandidates(repo.rawUrl || repo.indexUrl);
  const tryList = candidates.length > 0 ? candidates : [repo];
  let lastErr: Error | undefined;

  for (const candidate of tryList) {
    try {
      const items = await fetchAndParseIReaderIndex(candidate);
      repoCache[cacheKey] = { fetchedAt: now, resolved: candidate, items };
      repoCache[candidate.indexUrl] = {
        fetchedAt: now,
        resolved: candidate,
        items,
      };
      return { items, resolved: candidate };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw (
    lastErr || new Error('Failed to load IReader repository: ' + repo.indexUrl)
  );
}

function buildIconUrl(repoUrl: string, apk: string | undefined): string {
  const name = (apk || '').trim();
  if (!name || !isSafeFilename(name) || !/\.apk$/i.test(name)) {
    return '';
  }
  return repoUrl + 'icon/' + name.replace(/\.apk$/i, '.png');
}

function buildApkUrl(repoUrl: string, apk: string | undefined): string {
  const name = (apk || '').trim();
  if (!name || !isSafeFilename(name)) {
    return '';
  }
  return repoUrl + 'apk/' + name;
}

function formatLangLabel(lang: string | undefined): string {
  const code = (lang || 'unknown').toLowerCase();
  return LANG_NAMES[code] ? LANG_NAMES[code] + ' (' + code + ')' : code;
}

function encodeItemPath(repoUrl: string, pkg: string): string {
  return encodeURIComponent(JSON.stringify({ repo: repoUrl, pkg }));
}

function decodeItemPath(itemPath: string): { repo: string; pkg: string } {
  let decoded: string;
  try {
    decoded = decodeURIComponent(itemPath);
  } catch {
    decoded = itemPath;
  }
  try {
    const obj = JSON.parse(decoded) as { repo?: string; pkg?: string };
    const pkg = (obj.pkg || '').trim();
    if (!pkg) {
      throw new Error('Missing package name.');
    }
    return {
      repo: normalizeRepoUrl(obj.repo || DEFAULT_REPO_URL),
      pkg,
    };
  } catch {
    throw new Error('Invalid IReader directory item path: ' + itemPath);
  }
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

function findByPkg(
  items: IReaderExtension[],
  pkg: string,
): IReaderExtension | undefined {
  for (const item of items) {
    if ((item.pkg || '').trim() === pkg) {
      return item;
    }
  }
  return undefined;
}

type RepoExtRecord = {
  repo: string;
  ext: IReaderExtension;
  isCustom: boolean;
  isSaved?: boolean;
  errorMessage?: string;
};

function sortRecords(
  records: RepoExtRecord[],
  sortBy: string,
): RepoExtRecord[] {
  const copy = records.slice();
  copy.sort(function (a, b) {
    const aErr = a.errorMessage ? 0 : 1;
    const bErr = b.errorMessage ? 0 : 1;
    if (aErr !== bErr) return aErr - bErr;
    const aCust = a.isCustom ? 0 : 1;
    const bCust = b.isCustom ? 0 : 1;
    if (aCust !== bCust) return aCust - bCust;
    if (sortBy === 'code') {
      const diff = (b.ext.code || 0) - (a.ext.code || 0);
      if (diff !== 0) return diff;
    } else if (sortBy === 'lang') {
      const la = (a.ext.lang || '').toLowerCase();
      const lb = (b.ext.lang || '').toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
    }
    const na = (a.ext.name || a.ext.pkg || '').toLowerCase();
    const nb = (b.ext.name || b.ext.pkg || '').toLowerCase();
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  });
  return copy;
}

function toNovelItem(rec: RepoExtRecord): Plugin.NovelItem {
  if (rec.errorMessage) {
    const payload = JSON.stringify({
      repo: rec.repo,
      message: rec.errorMessage,
    });
    return {
      name: '[REPO ERROR] ' + rec.repo.replace(/^https?:\/\//i, ''),
      path: ERROR_PATH_PREFIX + encodeURIComponent(payload),
    };
  }
  const ext = rec.ext;
  const pkg = (ext.pkg || '').trim();
  const lang = (ext.lang || '').toUpperCase();
  const nsfwTag = ext.nsfw ? ' [NSFW]' : '';
  const langTag = lang ? ' [' + lang + ']' : '';
  const customTag = rec.isCustom ? ' [CUSTOM]' : '';
  const savedTag = rec.isSaved ? ' [SAVED]' : '';
  return {
    name: (ext.name || pkg) + langTag + nsfwTag + customTag + savedTag,
    path: encodeItemPath(rec.repo, pkg),
    cover: buildIconUrl(rec.repo, ext.apk) || undefined,
  };
}

class IReaderRepoDirectory implements Plugin.PluginBase {
  id = 'ireader';
  name = 'IReader Repo Directory';
  icon = 'src/multi/ireader/icon.png';
  site = GITHUB_REPO_URL;
  version = '1.3.0';

  pluginSettings = {
    repositories: {
      type: 'Text',
      label: 'Repositories (URLs, press Done to save)',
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
        { label: 'English (en)', value: 'en' },
        { label: 'Multi (multi)', value: 'multi' },
        { label: 'Arabic (ar)', value: 'ar' },
        { label: 'Spanish (es)', value: 'es' },
        { label: 'French (fr)', value: 'fr' },
        { label: 'Indonesian (in)', value: 'in' },
        { label: 'Japanese (jp)', value: 'jp' },
        { label: 'Portuguese (pt)', value: 'pt' },
        { label: 'Russian (ru)', value: 'ru' },
        { label: 'Turkish (tu)', value: 'tu' },
        { label: 'Ukrainian (uk)', value: 'uk' },
        { label: 'Chinese (zh)', value: 'zh' },
      ],
    },
    nsfwFilter: {
      type: 'Select',
      label: 'Content rating (NSFW)',
      value: 'all',
      options: [
        { label: 'All (SFW + NSFW)', value: 'all' },
        { label: 'SFW Only', value: 'sfw' },
        { label: 'NSFW Only', value: 'nsfw' },
      ],
    },
    saveEntries: {
      type: 'Switch',
      label: 'Save viewed entries privately (metadata only)',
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
      value: 'follow',
      options: [
        { label: 'Follow Plugin Settings', value: 'follow' },
        { label: 'Use Default + Saved Repos', value: 'use' },
        { label: 'Use Saved Repos Only', value: 'saved' },
        { label: 'Default Repo Only', value: 'default' },
        { label: 'Remove Entered Repo URL(s)', value: 'remove' },
        { label: 'Clear All Saved Repos', value: 'clear' },
        { label: 'Clear Private Saved Entries', value: 'clearSaved' },
      ],
    },
    view: {
      type: FilterTypes.Picker,
      label: 'View',
      value: 'all',
      options: [
        { label: 'All Repository Extensions', value: 'all' },
        { label: 'Private Saved (Metadata Only)', value: 'saved' },
      ],
    },
    lang: {
      type: FilterTypes.Picker,
      label: 'Language',
      value: 'any',
      options: [
        { label: 'All / Use Plugin Settings', value: 'any' },
        { label: 'English (en)', value: 'en' },
        { label: 'Multi (multi)', value: 'multi' },
        { label: 'Arabic (ar)', value: 'ar' },
        { label: 'Spanish (es)', value: 'es' },
        { label: 'French (fr)', value: 'fr' },
        { label: 'Indonesian (in)', value: 'in' },
        { label: 'Japanese (jp)', value: 'jp' },
        { label: 'Portuguese (pt)', value: 'pt' },
        { label: 'Russian (ru)', value: 'ru' },
        { label: 'Turkish (tu)', value: 'tu' },
        { label: 'Ukrainian (uk)', value: 'uk' },
        { label: 'Chinese (zh)', value: 'zh' },
      ],
    },
    nsfw: {
      type: FilterTypes.Picker,
      label: 'Content Rating',
      value: 'follow',
      options: [
        { label: 'Follow Plugin Settings', value: 'follow' },
        { label: 'All (SFW + NSFW)', value: 'all' },
        { label: 'SFW Only', value: 'sfw' },
        { label: 'NSFW Only', value: 'nsfw' },
      ],
    },
    sort: {
      type: FilterTypes.Picker,
      label: 'Sort by',
      value: 'name',
      options: [
        { label: 'Name (A-Z)', value: 'name' },
        { label: 'Version Code (Highest)', value: 'code' },
        { label: 'Language', value: 'lang' },
      ],
    },
    saveEntries: {
      type: FilterTypes.Switch,
      label: 'Save Viewed Entries Privately (this session)',
      value: false,
    },
  } satisfies Filters;

  private async handleRepoAction(
    rawCustomRepo: string,
    repoAction: string,
  ): Promise<string> {
    if (repoAction === 'clearSaved') {
      clearSavedEntries();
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
        for (const cand of buildIndexCandidates(tok)) {
          toRemove[cand.baseUrl] = true;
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
            'Invalid IReader repository URL "' +
              tok +
              '". Use an https:// URL pointing to the repov2 folder, GitHub URL, or index.json.',
          );
        }
        // Validate & auto-resolve GitHub/index.min.json URLs before saving.
        const loaded = await getRepoExtensions(parsed, true);
        const resolved = loaded.resolved;
        if (!byBase[resolved.baseUrl]) {
          byBase[resolved.baseUrl] = resolved;
          updated.unshift(resolved);
        } else {
          byBase[resolved.baseUrl].indexUrl = resolved.indexUrl;
        }
      }
      saveRepos(updated);
    }

    if (
      repoAction === 'saved' ||
      repoAction === 'default' ||
      repoAction === 'use'
    ) {
      safeStorageSet(SETTING_REPO_MODE, repoAction);
      return repoAction;
    }
    // 'follow' or unspecified: NEVER overwrite the user's Plugin Settings!
    return getRepoMode();
  }

  private matchesFilters(
    ext: IReaderExtension,
    langFilter: string,
    selectedLangs: string[],
    nsfwFilter: string,
  ): boolean {
    if (!(ext.pkg || '').trim()) {
      return false;
    }
    const code = (ext.lang || '').toLowerCase();
    if (langFilter !== 'any') {
      if (code !== langFilter) {
        return false;
      }
    } else if (selectedLangs.length > 0 && selectedLangs.indexOf(code) === -1) {
      return false;
    }
    if (nsfwFilter === 'sfw' && ext.nsfw) {
      return false;
    }
    if (nsfwFilter === 'nsfw' && !ext.nsfw) {
      return false;
    }
    return true;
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
    const customRepoRaw = readFilterValue(rawFilters, 'customRepo', '');
    const repoAction = readFilterValue(rawFilters, 'repoAction', 'follow');
    const view = readFilterValue(rawFilters, 'view', 'all');
    const langFilter = readFilterValue(rawFilters, 'lang', 'any').toLowerCase();
    const selectedLangs = getSelectedLanguages();
    const rawNsfw = readFilterValue(rawFilters, 'nsfw', 'follow').toLowerCase();
    const nsfwFilter = rawNsfw === 'follow' ? getDefaultNsfwFilter() : rawNsfw;
    const sortBy =
      options && options.showLatestNovels
        ? 'code'
        : readFilterValue(rawFilters, 'sort', 'name');

    // Never overwrite Plugin Settings saveEntries with default filter `false`.
    if (readBoolFilter(rawFilters, 'saveEntries', false)) {
      safeStorageSet(SETTING_SAVE_ENTRIES, true);
    }

    const mode = await this.handleRepoAction(customRepoRaw, repoAction);

    if (view === 'saved') {
      const savedMap = getSavedEntries();
      const savedRecords: RepoExtRecord[] = [];
      for (const key of Object.keys(savedMap)) {
        const entry = savedMap[key];
        if (
          entry &&
          entry.ext &&
          this.matchesFilters(entry.ext, langFilter, selectedLangs, nsfwFilter)
        ) {
          savedRecords.push({
            repo: entry.repo,
            ext: entry.ext,
            isCustom: entry.repo !== DEFAULT_REPO_URL,
            isSaved: true,
          });
        }
      }
      const sorted = sortRecords(savedRecords, sortBy);
      const start = (safePage - 1) * PAGE_SIZE;
      return sorted.slice(start, start + PAGE_SIZE).map(toNovelItem);
    }

    const repos = getActiveRepos(mode);
    if (repos.length === 0) {
      throw new Error(
        'No custom IReader repositories are saved yet. Paste a repo URL in Plugin Settings → Repositories (and press Done on keyboard), or in Browse → Filter → "Add / Custom Repo URL(s)".',
      );
    }

    const filtered: RepoExtRecord[] = [];
    const seenKeys: Record<string, boolean> = {};
    let loadedAny = false;
    let lastError: Error | undefined;

    for (const repo of repos) {
      try {
        const loaded = await getRepoExtensions(repo);
        loadedAny = true;
        const resolvedBase = loaded.resolved.baseUrl;
        const isCustom = resolvedBase !== DEFAULT_REPO_URL;
        for (const ext of loaded.items) {
          if (
            !this.matchesFilters(ext, langFilter, selectedLangs, nsfwFilter)
          ) {
            continue;
          }
          const key = buildEntryKey(resolvedBase, (ext.pkg || '').trim());
          if (!seenKeys[key]) {
            seenKeys[key] = true;
            filtered.push({ repo: resolvedBase, ext, isCustom });
          }
        }
      } catch (err) {
        const errObj = err instanceof Error ? err : new Error(String(err));
        lastError = errObj;
        if (repo.baseUrl !== DEFAULT_REPO_URL) {
          filtered.push({
            repo: repo.indexUrl,
            ext: {},
            isCustom: true,
            errorMessage: errObj.message,
          });
        }
      }
    }

    if (!loadedAny && lastError) {
      throw lastError;
    }

    const sorted = sortRecords(filtered, sortBy);
    const start = (safePage - 1) * PAGE_SIZE;
    return sorted.slice(start, start + PAGE_SIZE).map(toNovelItem);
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
    const matches: RepoExtRecord[] = [];
    const seenKeys: Record<string, boolean> = {};
    let loadedAny = false;
    let lastError: Error | undefined;

    for (const repo of activeRepos) {
      try {
        const loaded = await getRepoExtensions(repo);
        loadedAny = true;
        const resolvedBase = loaded.resolved.baseUrl;
        const isCustom = resolvedBase !== DEFAULT_REPO_URL;
        for (const ext of loaded.items) {
          const pkg = (ext.pkg || '').trim();
          if (!pkg) {
            continue;
          }
          const lang = (ext.lang || '').toLowerCase();
          const haystack = [
            ext.name || '',
            pkg,
            lang,
            lang ? '[' + lang + ']' : '',
            ext.nsfw ? 'nsfw [nsfw]' : 'sfw',
            LANG_NAMES[lang] || '',
            ext.description || '',
            ext.sourceDir || '',
            ext.apk || '',
            ext.id !== undefined ? String(ext.id) : '',
            resolvedBase,
            isCustom ? 'custom [custom]' : '',
          ].join(' ');
          if (terms.length === 0 || matchesSearch(haystack, terms)) {
            const key = buildEntryKey(resolvedBase, pkg);
            if (!seenKeys[key]) {
              seenKeys[key] = true;
              matches.push({ repo: resolvedBase, ext, isCustom });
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

    const sorted = sortRecords(matches, 'name');
    const start = (safePage - 1) * PAGE_SIZE;
    return sorted.slice(start, start + PAGE_SIZE).map(toNovelItem);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    if (novelPath.indexOf(ERROR_PATH_PREFIX) === 0) {
      const payload = JSON.parse(
        decodeURIComponent(novelPath.slice(ERROR_PATH_PREFIX.length)),
      ) as { repo: string; message: string };
      return {
        path: novelPath,
        name: 'Repository Error',
        status: NovelStatus.Unknown,
        summary:
          'Could not load IReader repository:\n' +
          payload.repo +
          '\n\nError: ' +
          payload.message +
          '\n\nDouble-check the URL points to a valid IReader repov2 repository (GitHub URL, raw folder URL, index.json, or index.min.json).',
        chapters: [
          {
            name: 'Error Details',
            path: novelPath,
            chapterNumber: 1,
          },
        ],
      };
    }

    const decoded = decodeItemPath(novelPath);
    const savedRepos = getSavedRepos();
    const indexUrl = getRepoIndexUrl(decoded.repo, savedRepos);
    const entryKey = buildEntryKey(decoded.repo, decoded.pkg);
    let savedEntry = getSavedEntries()[entryKey];
    let ext: IReaderExtension | undefined;

    try {
      const loaded = await getRepoExtensions({
        baseUrl: decoded.repo,
        indexUrl,
      });
      ext = findByPkg(loaded.items, decoded.pkg);
    } catch (err) {
      if (!savedEntry) {
        throw err;
      }
      ext = savedEntry.ext;
    }

    if (!ext && savedEntry) {
      ext = savedEntry.ext;
    }
    if (!ext) {
      throw new Error(
        'IReader extension "' + decoded.pkg + '" was not found in index.json.',
      );
    }

    if (isSaveEnabled()) {
      saveEntry(decoded.repo, ext);
      savedEntry = getSavedEntries()[entryKey];
    }

    const genres = ['IReader', formatLangLabel(ext.lang)];
    genres.push(ext.nsfw ? 'NSFW' : 'SFW');

    const info: { label: string; value: string }[] = [
      { label: 'Package', value: ext.pkg || decoded.pkg },
      { label: 'Version', value: ext.version || 'Unknown' },
      {
        label: 'Version Code',
        value: ext.code !== undefined ? String(ext.code) : 'Unknown',
      },
      { label: 'Language', value: formatLangLabel(ext.lang) },
      {
        label: 'Source ID',
        value: ext.id !== undefined ? String(ext.id) : 'Unknown',
      },
      { label: 'NSFW', value: ext.nsfw ? 'Yes' : 'No' },
      { label: 'Repository', value: decoded.repo },
      {
        label: 'Private Bookmark',
        value: savedEntry ? 'Saved in LNReader (metadata only)' : 'Not saved',
      },
    ];
    if (ext.sourceDir) {
      info.push({ label: 'Source Dir', value: ext.sourceDir });
    }
    if (ext.apk) {
      info.push({ label: 'APK', value: ext.apk });
    }

    const desc = (ext.description || '').trim();
    const summaryParts: string[] = [];
    if (desc) {
      summaryParts.push(desc);
    }
    summaryParts.push(
      'Custom repositories and saved bookmarks stay strictly inside LNReader private plugin storage — no APKs are downloaded or installed on Android. Unlike Tsundoku (which installs APKs and loads compiled Kotlin/DEX bytecode via PathClassLoader), LNReader JS plugins cannot execute IReader APK extensions.',
    );

    return {
      path: novelPath,
      name: (ext.name || decoded.pkg).trim(),
      cover: buildIconUrl(decoded.repo, ext.apk) || undefined,
      genres: genres.join(','),
      status: NovelStatus.Completed,
      summary: summaryParts.join('\n\n'),
      info,
      chapters: [
        {
          name: 'Overview & Download Links',
          path: novelPath,
          chapterNumber: 1,
        },
      ],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    if (chapterPath.indexOf(ERROR_PATH_PREFIX) === 0) {
      const payload = JSON.parse(
        decodeURIComponent(chapterPath.slice(ERROR_PATH_PREFIX.length)),
      ) as { repo: string; message: string };
      return (
        '<h2>Repository Load Failed</h2>' +
        '<p><strong>URL:</strong> ' +
        escapeHtml(payload.repo) +
        '</p>' +
        '<p><strong>Error:</strong> ' +
        escapeHtml(payload.message) +
        '</p>' +
        '<p>Supported formats include:</p><ul>' +
        '<li><code>https://raw.githubusercontent.com/IReaderorg/IReader-extensions/repov2/</code></li>' +
        '<li><code>https://github.com/IReaderorg/IReader-extensions</code></li>' +
        '<li><code>https://github.com/user/repo/tree/repov2</code></li>' +
        '<li><code>https://.../index.min.json</code></li>' +
        '</ul>'
      );
    }

    const decoded = decodeItemPath(chapterPath);
    const savedRepos = getSavedRepos();
    const indexUrl = getRepoIndexUrl(decoded.repo, savedRepos);
    const entryKey = buildEntryKey(decoded.repo, decoded.pkg);
    let savedEntry = getSavedEntries()[entryKey];
    let ext: IReaderExtension | undefined;

    try {
      const loaded = await getRepoExtensions({
        baseUrl: decoded.repo,
        indexUrl,
      });
      ext = findByPkg(loaded.items, decoded.pkg);
    } catch (err) {
      if (!savedEntry) {
        throw err;
      }
      ext = savedEntry.ext;
    }

    if (!ext && savedEntry) {
      ext = savedEntry.ext;
    }
    if (!ext) {
      throw new Error(
        'IReader extension "' + decoded.pkg + '" was not found in index.json.',
      );
    }

    if (isSaveEnabled()) {
      saveEntry(decoded.repo, ext);
      savedEntry = getSavedEntries()[entryKey];
    }

    const apkUrl = buildApkUrl(decoded.repo, ext.apk);
    const iconUrl = buildIconUrl(decoded.repo, ext.apk);
    const rows: [string, string][] = [
      ['Name', ext.name || decoded.pkg],
      ['Package', ext.pkg || decoded.pkg],
      ['Language', formatLangLabel(ext.lang)],
      ['Version', ext.version || 'Unknown'],
      ['Version Code', ext.code !== undefined ? String(ext.code) : 'Unknown'],
      ['Source ID', ext.id !== undefined ? String(ext.id) : 'Unknown'],
      ['NSFW', ext.nsfw ? 'Yes' : 'No'],
      ['Source Dir', ext.sourceDir || 'Unknown'],
      ['Repository', decoded.repo],
      [
        'Private Storage',
        savedEntry
          ? 'Bookmarked privately inside LNReader (metadata only)'
          : 'Not saved (enable "Save Viewed Entries Privately" filter)',
      ],
    ];
    if (ext.assetsDir) {
      rows.push(['Assets Dir', ext.assetsDir]);
    }
    if (ext.apk) {
      rows.push(['APK File', ext.apk]);
    }

    const links: [string, string][] = [];
    if (apkUrl) {
      links.push(['APK Download', apkUrl]);
    }
    if (iconUrl) {
      links.push(['Icon', iconUrl]);
    }
    links.push(['Repository Index', indexUrl]);
    links.push(['IReader Extensions GitHub', GITHUB_REPO_URL]);
    links.push([
      'JS Bundle Index (IReader repov2)',
      decoded.repo + 'js/js-index.json',
    ]);

    const parts: string[] = [];
    parts.push('<h2>' + escapeHtml(ext.name || decoded.pkg) + '</h2>');
    if ((ext.description || '').trim()) {
      parts.push('<p>' + escapeHtml((ext.description || '').trim()) + '</p>');
    }
    parts.push(
      "<p><strong>Private plugin storage only:</strong> Custom repositories and saved entries live inside LNReader's private <code>plugin_db</code> storage — nothing is installed on Android. LNReader cannot install APKs or execute compiled Kotlin/DEX bytecode via <code>PathClassLoader</code>.</p>",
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

  resolveUrl(path: string): string {
    if (path.indexOf(ERROR_PATH_PREFIX) === 0) {
      return GITHUB_REPO_URL;
    }
    try {
      const decoded = decodeItemPath(path);
      return (
        GITHUB_REPO_URL +
        '/tree/repov2/apk?search=' +
        encodeURIComponent(decoded.pkg)
      );
    } catch {
      return GITHUB_REPO_URL;
    }
  }
}

export default new IReaderRepoDirectory();
