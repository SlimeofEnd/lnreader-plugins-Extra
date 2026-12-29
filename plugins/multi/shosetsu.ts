import { fetchApi } from '@libs/fetch';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { Plugin } from '@/types/plugin';

const DEFAULT_REPO_URL = 'https://gitlab.com/shosetsuorg/extensions/-/raw/dev/';
const SITE_URL = 'https://shosetsu.app/';
const PAGE_SIZE = 24;
const CACHE_TTL_MS = 5 * 60 * 1000;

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

type DecodedNovelPath = {
  repo: string;
  kind: 'script' | 'lib';
  lang: string;
  name: string;
};

const repoCache: Record<string, CachedRepo> = {};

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

function isSafeSegment(value: string): boolean {
  if (!value || value.indexOf('..') !== -1) {
    return false;
  }
  return /^[A-Za-z0-9._\-\s()]+$/.test(value);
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

async function getRepoIndex(repoUrl: string): Promise<ShosetsuRepoIndex> {
  const normalized = normalizeRepoUrl(repoUrl);
  const cached = repoCache[normalized];
  const now = Date.now();
  if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.index;
  }
  const raw = await fetchRepoText(normalized + 'index.json');
  let parsed: ShosetsuRepoIndex;
  try {
    parsed = JSON.parse(raw) as ShosetsuRepoIndex;
  } catch {
    throw new Error(
      'Shosetsu repository returned invalid JSON from ' +
        normalized +
        'index.json.',
    );
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Shosetsu repository index.json is empty or malformed.');
  }
  repoCache[normalized] = { fetchedAt: now, index: parsed };
  return parsed;
}

function encodeNovelPath(info: DecodedNovelPath): string {
  const raw = JSON.stringify(info);
  return encodeURIComponent(raw);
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

class ShosetsuRepoDirectory implements Plugin.PluginBase {
  id = 'shosetsu';
  name = 'Shosetsu Repo Directory';
  icon = 'src/multi/shosetsu/icon.png';
  site = SITE_URL;
  version = '1.0.0';

  filters = {
    repo: {
      type: FilterTypes.Picker,
      label: 'Repository',
      value: DEFAULT_REPO_URL,
      options: [
        {
          label: 'Official Universe (GitLab)',
          value: DEFAULT_REPO_URL,
        },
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
  } satisfies Filters;

  private buildListItems(
    index: ShosetsuRepoIndex,
    repoUrl: string,
    entryType: string,
    langFilter: string,
    sortByName: boolean,
  ): Plugin.NovelItem[] {
    const items: Plugin.NovelItem[] = [];
    const scripts = index.scripts || [];
    const libs = index.libraries || [];

    if (entryType === 'scripts' || entryType === 'all') {
      for (const s of scripts) {
        const fileName = (s.fileName || s.name || '').trim();
        const lang = (s.lang || 'all').trim();
        if (!fileName || !isSafeSegment(fileName) || !isSafeSegment(lang)) {
          continue;
        }
        if (langFilter !== 'any' && lang.toLowerCase() !== langFilter) {
          continue;
        }
        const label = (s.name || fileName).trim();
        const suffix = lang ? ' [' + lang.toUpperCase() + ']' : '';
        items.push({
          name: label + suffix,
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
        if (entryType === 'all' && langFilter !== 'any') {
          continue;
        }
        items.push({
          name: '[LIB] ' + libName + (lib.ver ? ' v' + lib.ver : ''),
          path: encodeNovelPath({
            repo: repoUrl,
            kind: 'lib',
            lang: 'lib',
            name: libName,
          }),
        });
      }
    }

    if (sortByName) {
      items.sort(function (a, b) {
        const la = a.name.toLowerCase();
        const lb = b.name.toLowerCase();
        if (la < lb) return -1;
        if (la > lb) return 1;
        return 0;
      });
    }

    return items;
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
    const repoUrl = normalizeRepoUrl(
      readFilterValue(rawFilters, 'repo', DEFAULT_REPO_URL),
    );
    const entryType = readFilterValue(rawFilters, 'entryType', 'scripts');
    const langFilter = readFilterValue(rawFilters, 'lang', 'any').toLowerCase();
    const index = await getRepoIndex(repoUrl);
    const showLatest = Boolean(options && options.showLatestNovels);
    const items = this.buildListItems(
      index,
      repoUrl,
      entryType,
      langFilter,
      !showLatest,
    );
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
    const repoUrl = normalizeRepoUrl(DEFAULT_REPO_URL);
    const index = await getRepoIndex(repoUrl);
    const results: Plugin.NovelItem[] = [];

    const scripts = index.scripts || [];
    for (const s of scripts) {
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
      ].join(' ');
      if (terms.length === 0 || matchesSearch(haystack, terms)) {
        results.push({
          name: (s.name || fileName) + ' [' + lang.toUpperCase() + ']',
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

    const libs = index.libraries || [];
    for (const lib of libs) {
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
      ].join(' ');
      if (terms.length === 0 || matchesSearch(haystack, terms)) {
        results.push({
          name: '[LIB] ' + libName + (lib.ver ? ' v' + lib.ver : ''),
          path: encodeNovelPath({
            repo: repoUrl,
            kind: 'lib',
            lang: 'lib',
            name: libName,
          }),
        });
      }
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
    const index = await getRepoIndex(info.repo);

    if (info.kind === 'lib') {
      const libs = index.libraries || [];
      let lib: ShosetsuLibrary | undefined;
      for (const item of libs) {
        if ((item.name || '').trim() === info.name) {
          lib = item;
          break;
        }
      }
      if (!lib) {
        throw new Error(
          'Shosetsu library "' + info.name + '" was not found in index.json.',
        );
      }
      const extraInfo: { label: string; value: string }[] = [
        { label: 'Type', value: 'Lua Library' },
        { label: 'Version', value: lib.ver || 'Unknown' },
      ];
      if (lib.hash) {
        extraInfo.push({ label: 'SHA-256', value: lib.hash });
      }
      return {
        path: novelPath,
        name: '[LIB] ' + (lib.name || info.name),
        genres: 'Lua Library,Shosetsu',
        status: NovelStatus.Completed,
        summary:
          'Shared Shosetsu Lua library "' +
          info.name +
          '" (v' +
          (lib.ver || '?') +
          ').\n\nRead-only directory entry: LNReader plugins run in a sandboxed JavaScript runtime and cannot execute Shosetsu Lua libraries or dynamically register sources. Open the chapters below to inspect metadata, links, and raw Lua source.',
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

    const scripts = index.scripts || [];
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
    if (!script) {
      throw new Error(
        'Shosetsu extension "' +
          info.name +
          '" (' +
          info.lang +
          ') was not found in index.json.',
      );
    }

    const extraInfo: { label: string; value: string }[] = [
      { label: 'ID', value: script.id !== undefined ? String(script.id) : '?' },
      { label: 'Language', value: formatLangLabel(info.lang) },
      { label: 'Version', value: script.ver || 'Unknown' },
      { label: 'Library Ver', value: script.libVer || 'Unknown' },
      { label: 'Type', value: script.type || 'LuaScript' },
    ];
    if (script.md5) {
      extraInfo.push({ label: 'MD5', value: script.md5 });
    }

    const displayName = (script.name || info.name).trim();
    return {
      path: novelPath,
      name: displayName,
      cover: rewriteIconUrl(script.imageURL, info.repo) || undefined,
      genres: [
        'Shosetsu',
        formatLangLabel(info.lang),
        script.type || 'LuaScript',
      ].join(','),
      status: NovelStatus.Completed,
      summary:
        displayName +
        ' v' +
        (script.ver || '?') +
        ' (' +
        formatLangLabel(info.lang) +
        ') from the Shosetsu extension repository.\n\nRead-only directory entry: Unlike Tsundoku (which embeds LuaJ / Shosetsu kotlin-lib), LNReader runs sandboxed single-source JS plugins and cannot execute Lua extensions or register multiple dynamic sources. Open the chapters below to inspect metadata, direct links, and the raw Lua source code.',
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
    const index = await getRepoIndex(info.repo);
    const scriptUrl = buildScriptSourceUrl(info);

    if (decoded.view === 'source') {
      let targetUrl = scriptUrl;
      if (info.kind === 'lib') {
        const libs = index.libraries || [];
        for (const item of libs) {
          if ((item.name || '').trim() === info.name && item.url) {
            targetUrl = item.url as string;
            break;
          }
        }
      }
      const source = await fetchRepoText(targetUrl);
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
      const libs = index.libraries || [];
      let lib: ShosetsuLibrary | undefined;
      for (const item of libs) {
        if ((item.name || '').trim() === info.name) {
          lib = item;
          break;
        }
      }
      if (!lib) {
        throw new Error('Shosetsu library "' + info.name + '" not found.');
      }
      const libUrl = lib.url || scriptUrl;
      return buildOverviewHtml(
        'Shosetsu Library: ' + (lib.name || info.name),
        [
          ['Name', lib.name || info.name],
          ['Version', lib.ver || 'Unknown'],
          ['SHA-256', lib.hash || 'None'],
        ],
        [
          ['Library File (.lua)', libUrl],
          ['Repository Index', info.repo + 'index.json'],
          [
            'Shosetsu Docs',
            'https://shosetsu.app/help/guides/repositories.html',
          ],
        ],
        'LNReader cannot execute Shosetsu Lua libraries inside its JS plugin sandbox. Use the Source Code chapter to inspect the script.',
      );
    }

    const scripts = index.scripts || [];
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
    if (!script) {
      throw new Error(
        'Shosetsu extension "' + info.name + '" (' + info.lang + ') not found.',
      );
    }
    const iconUrl = rewriteIconUrl(script.imageURL, info.repo);
    const links: [string, string][] = [
      ['Lua Script (.lua)', scriptUrl],
      ['Repository Index', info.repo + 'index.json'],
    ];
    if (iconUrl) {
      links.push(['Icon', iconUrl]);
    }
    links.push([
      'Shosetsu Repositories Guide',
      'https://shosetsu.app/help/guides/repositories.html',
    ]);
    return buildOverviewHtml(
      (script.name || info.name) + ' (Shosetsu)',
      [
        ['Name', script.name || info.name],
        ['File Name', info.name + '.lua'],
        ['ID', script.id !== undefined ? String(script.id) : 'Unknown'],
        ['Language', formatLangLabel(info.lang)],
        ['Version', script.ver || 'Unknown'],
        ['Library Version', script.libVer || 'Unknown'],
        ['Type', script.type || 'LuaScript'],
        ['MD5', script.md5 || 'None'],
      ],
      links,
      'This directory plugin mirrors Shosetsu index.json metadata for browsing. LNReader cannot execute Lua extensions or dynamically register multiple sources.',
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
