import { fetchApi } from '@libs/fetch';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { Plugin } from '@/types/plugin';

const DEFAULT_REPO_URL =
  'https://raw.githubusercontent.com/IReaderorg/IReader-extensions/repov2/';
const GITHUB_REPO_URL = 'https://github.com/IReaderorg/IReader-extensions';
const PAGE_SIZE = 24;
const CACHE_TTL_MS = 5 * 60 * 1000;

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

type CachedIReaderRepo = {
  fetchedAt: number;
  items: IReaderExtension[];
};

const repoCache: Record<string, CachedIReaderRepo> = {};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeRepoUrl(url: string): string {
  const trimmed = (url || DEFAULT_REPO_URL).trim();
  const base = trimmed || DEFAULT_REPO_URL;
  return base.charAt(base.length - 1) === '/' ? base : base + '/';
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

async function getRepoExtensions(repoUrl: string): Promise<IReaderExtension[]> {
  const normalized = normalizeRepoUrl(repoUrl);
  const cached = repoCache[normalized];
  const now = Date.now();
  if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.items;
  }
  const url = normalized + 'index.json';
  const res = await fetchApi(url, { headers: HEADERS });
  const body = await safeReadText(res);
  if (isChallengeBody(res.status, body)) {
    throw new Error(
      'IReader repository blocked automated access (HTTP ' +
        res.status +
        ' challenge). Open ' +
        url +
        ' in WebView to verify.',
    );
  }
  if (!res.ok) {
    throw new Error(
      'Failed to fetch IReader repository ' +
        url +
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
      'IReader repository returned invalid JSON from ' + url + '.',
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error('IReader repository index.json is not an array.');
  }
  const items = parsed as IReaderExtension[];
  repoCache[normalized] = { fetchedAt: now, items };
  return items;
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

function sortExtensions(
  items: IReaderExtension[],
  sortBy: string,
): IReaderExtension[] {
  const copy = items.slice();
  copy.sort(function (a, b) {
    if (sortBy === 'code') {
      const diff = (b.code || 0) - (a.code || 0);
      if (diff !== 0) return diff;
    } else if (sortBy === 'lang') {
      const la = (a.lang || '').toLowerCase();
      const lb = (b.lang || '').toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
    }
    const na = (a.name || a.pkg || '').toLowerCase();
    const nb = (b.name || b.pkg || '').toLowerCase();
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  });
  return copy;
}

function toNovelItem(repoUrl: string, ext: IReaderExtension): Plugin.NovelItem {
  const pkg = (ext.pkg || '').trim();
  const lang = (ext.lang || '').toUpperCase();
  const nsfwTag = ext.nsfw ? ' [NSFW]' : '';
  const langTag = lang ? ' [' + lang + ']' : '';
  return {
    name: (ext.name || pkg) + langTag + nsfwTag,
    path: encodeItemPath(repoUrl, pkg),
    cover: buildIconUrl(repoUrl, ext.apk) || undefined,
  };
}

class IReaderRepoDirectory implements Plugin.PluginBase {
  id = 'ireader';
  name = 'IReader Repo Directory';
  icon = 'src/multi/ireader/icon.png';
  site = GITHUB_REPO_URL;
  version = '1.0.0';

  filters = {
    lang: {
      type: FilterTypes.Picker,
      label: 'Language',
      value: 'any',
      options: [
        { label: 'All Languages', value: 'any' },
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
      value: 'all',
      options: [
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
  } satisfies Filters;

  async popularNovels(
    pageNo: number,
    options?: Partial<Plugin.PopularNovelsOptions<Filters>>,
  ): Promise<Plugin.NovelItem[]> {
    const safePage = pageNo > 0 ? pageNo : 1;
    const rawFilters =
      options && options.filters
        ? (options.filters as unknown as Record<string, unknown>)
        : undefined;
    const langFilter = readFilterValue(rawFilters, 'lang', 'any').toLowerCase();
    const nsfwFilter = readFilterValue(rawFilters, 'nsfw', 'all').toLowerCase();
    const sortBy =
      options && options.showLatestNovels
        ? 'code'
        : readFilterValue(rawFilters, 'sort', 'name');
    const repoUrl = normalizeRepoUrl(DEFAULT_REPO_URL);
    const items = await getRepoExtensions(repoUrl);

    const filtered: IReaderExtension[] = [];
    for (const ext of items) {
      if (!(ext.pkg || '').trim()) {
        continue;
      }
      if (
        langFilter !== 'any' &&
        (ext.lang || '').toLowerCase() !== langFilter
      ) {
        continue;
      }
      if (nsfwFilter === 'sfw' && ext.nsfw) {
        continue;
      }
      if (nsfwFilter === 'nsfw' && !ext.nsfw) {
        continue;
      }
      filtered.push(ext);
    }

    const sorted = sortExtensions(filtered, sortBy);
    const start = (safePage - 1) * PAGE_SIZE;
    return sorted
      .slice(start, start + PAGE_SIZE)
      .map(ext => toNovelItem(repoUrl, ext));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const safePage = pageNo > 0 ? pageNo : 1;
    const query = (searchTerm || '').trim().toLowerCase();
    const terms = query ? query.split(/\s+/).filter(Boolean) : [];
    const repoUrl = normalizeRepoUrl(DEFAULT_REPO_URL);
    const items = await getRepoExtensions(repoUrl);
    const matches: IReaderExtension[] = [];

    for (const ext of items) {
      if (!(ext.pkg || '').trim()) {
        continue;
      }
      const lang = (ext.lang || '').toLowerCase();
      const haystack = [
        ext.name || '',
        ext.pkg || '',
        lang,
        lang ? '[' + lang + ']' : '',
        ext.nsfw ? 'nsfw [nsfw]' : 'sfw',
        LANG_NAMES[lang] || '',
        ext.description || '',
        ext.sourceDir || '',
        ext.apk || '',
        ext.id !== undefined ? String(ext.id) : '',
      ].join(' ');
      if (terms.length === 0 || matchesSearch(haystack, terms)) {
        matches.push(ext);
      }
    }

    const sorted = sortExtensions(matches, 'name');
    const start = (safePage - 1) * PAGE_SIZE;
    return sorted
      .slice(start, start + PAGE_SIZE)
      .map(ext => toNovelItem(repoUrl, ext));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const decoded = decodeItemPath(novelPath);
    const items = await getRepoExtensions(decoded.repo);
    const ext = findByPkg(items, decoded.pkg);
    if (!ext) {
      throw new Error(
        'IReader extension "' + decoded.pkg + '" was not found in index.json.',
      );
    }

    const genres = ['IReader', formatLangLabel(ext.lang)];
    if (ext.nsfw) {
      genres.push('NSFW');
    } else {
      genres.push('SFW');
    }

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
      'Read-only directory entry: Unlike Tsundoku (which installs Android APKs and loads compiled Kotlin/DEX bytecode via PathClassLoader), LNReader plugins run in a sandboxed JavaScript runtime and cannot install APKs or execute IReader extensions. Open the chapter below for metadata and direct download links.',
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
    const decoded = decodeItemPath(chapterPath);
    const items = await getRepoExtensions(decoded.repo);
    const ext = findByPkg(items, decoded.pkg);
    if (!ext) {
      throw new Error(
        'IReader extension "' + decoded.pkg + '" was not found in index.json.',
      );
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
    links.push(['Repository Index', decoded.repo + 'index.json']);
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
      '<p><strong>Read-only directory entry:</strong> LNReader cannot install Android APKs or dynamically load Kotlin/DEX bytecode via <code>PathClassLoader</code>. Use the links below to inspect or download the extension outside LNReader.</p>',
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
