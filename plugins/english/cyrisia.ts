import { load as loadCheerio } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';

type BookshelfItem = {
  name: string;
  epubs?: string[];
  count?: number;
  kind?: string;
  updated?: number;
  rating?: number;
  views?: number;
  week?: number;
  favorites?: number;
};

type IndexedItem = {
  name: string;
  lower: string;
  folded: string;
  coverFile?: string;
  views: number;
  order: number;
};

type RecentResponse = {
  ok?: boolean;
  series?: {
    name?: string;
    content_type?: string;
    cover_volume?: string;
  }[];
};

type ChapterData = {
  series?: string;
  rows?: [string, string, string?][];
};

const PAGE_SIZE = 24;
const CACHE_TTL_MS = 10 * 60 * 1000;

const HEADERS = {
  Accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
};

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

const SUFFIX_RE = /\s*\((?:light novel|web novel|comic|manga)\)\s*$/i;
const COMIC_SUFFIX_RE = /\s*\((?:comic|manga)\)\s*$/i;
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const NON_WORD_RE = /[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g;

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function foldTitle(value: string): string {
  let text = String(value || '').toLowerCase();
  if (typeof text.normalize === 'function') {
    try {
      text = text.normalize('NFKD').replace(COMBINING_MARKS_RE, '');
    } catch {
      // Older Hermes runtimes may not support NFKD normalization.
    }
  }
  return text.replace(NON_WORD_RE, '');
}

function tokenize(value: string): string[] {
  const parts = String(value || '')
    .toLowerCase()
    .split(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/);
  const tokens: string[] = [];
  for (const part of parts) {
    if (part.length > 0) {
      tokens.push(part);
    }
  }
  return tokens;
}

function parseReleaseDate(raw?: string): string | null {
  if (!raw) return null;
  const text = raw.trim();
  const match = text.match(/^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})/);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    if (month) {
      const day = match[2].padStart(2, '0');
      return `${match[3]}-${month}-${day}`;
    }
  }
  const isoMatch = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoMatch ? isoMatch[1] : null;
}

class Cyrisia implements Plugin.PluginBase {
  id = 'cyrisia';
  name = 'Cyrisia';
  icon = 'src/en/cyrisia/icon.png';
  site = 'https://cyrisia.com/';
  version = '1.0.1';

  private bookshelfCache: BookshelfItem[] | null = null;
  private bookshelfCacheTime = 0;
  private bookshelfPromise: Promise<BookshelfItem[]> | null = null;
  private bookshelfIndex: IndexedItem[] | null = null;

  private titlesIndex: IndexedItem[] | null = null;
  private titlesCacheTime = 0;
  private titlesPromise: Promise<IndexedItem[]> | null = null;

  filters = {
    sort: {
      type: FilterTypes.Picker,
      label: 'Sort by',
      value: 'views',
      options: [
        { label: 'Most Viewed', value: 'views' },
        { label: 'Trending (Weekly)', value: 'week' },
        { label: 'Recently Updated', value: 'updated' },
        { label: 'Highest Rated', value: 'rating' },
        { label: 'Most Favorited', value: 'favorites' },
        { label: 'Most Chapters', value: 'count' },
        { label: 'Title (A–Z)', value: 'title' },
      ],
    },
  } satisfies Filters;

  private toAbsoluteUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.indexOf('//') === 0) return `https:${trimmed}`;
    return `${this.site}${trimmed.replace(/^\/+/, '')}`;
  }

  private normalizePath(rawPath: string): string {
    const stripped = rawPath
      .trim()
      .replace(/^https?:\/\/[^/]+\/+/i, '')
      .split(/[?#]/)[0]
      .replace(/^\/+|\/+$/g, '');
    if (!stripped) return '';
    return stripped
      .split('/')
      .map(seg => encodeURIComponent(safeDecode(seg)))
      .join('/');
  }

  private buildCoverUrl(
    seriesName: string,
    firstFile?: string,
  ): string | undefined {
    if (!firstFile) return undefined;
    return `${this.site}api/cover?series=${encodeURIComponent(
      seriesName,
    )}&v=${encodeURIComponent(firstFile)}`;
  }

  private async fetchTextChecked(url: string): Promise<string> {
    const response = await fetchApi(url, { headers: HEADERS });
    if (response.status === 404) {
      throw new Error('Content not found on Cyrisia (HTTP 404).');
    }
    if (response.status === 429) {
      throw new Error('Too many requests (HTTP 429). Please try again later.');
    }
    if (!response.ok) {
      throw new Error(
        `Failed to fetch Cyrisia page (HTTP ${response.status}).`,
      );
    }
    return response.text();
  }

  private async getWebNovels(): Promise<BookshelfItem[]> {
    const now = Date.now();
    if (this.bookshelfCache && now - this.bookshelfCacheTime < CACHE_TTL_MS) {
      return this.bookshelfCache;
    }
    if (this.bookshelfPromise) {
      return this.bookshelfPromise;
    }

    const request = (async () => {
      const text = await this.fetchTextChecked(`${this.site}api/bookshelf`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Invalid JSON response from Cyrisia catalog API.');
      }
      if (!Array.isArray(parsed)) {
        throw new Error('Unexpected response format from Cyrisia catalog API.');
      }

      const novels = (parsed as BookshelfItem[]).filter(
        item =>
          item &&
          typeof item.name === 'string' &&
          item.name.trim().length > 0 &&
          item.kind === 'webnovel',
      );
      this.bookshelfCache = novels;
      this.bookshelfCacheTime = Date.now();
      this.bookshelfIndex = novels.map((item, idx) => ({
        name: item.name,
        lower: item.name.toLowerCase(),
        folded: foldTitle(item.name.replace(SUFFIX_RE, '')),
        coverFile:
          item.epubs && item.epubs.length > 0 ? item.epubs[0] : undefined,
        views: item.views || 0,
        order: idx,
      }));
      return novels;
    })();

    this.bookshelfPromise = request;
    try {
      return await request;
    } finally {
      this.bookshelfPromise = null;
    }
  }

  private async getSearchIndex(): Promise<IndexedItem[]> {
    const now = Date.now();
    if (this.bookshelfIndex && now - this.bookshelfCacheTime < CACHE_TTL_MS) {
      return this.bookshelfIndex;
    }
    if (this.titlesIndex && now - this.titlesCacheTime < CACHE_TTL_MS) {
      return this.titlesIndex;
    }
    if (this.titlesPromise) {
      return this.titlesPromise;
    }

    const request = (async () => {
      // Use the compact /api/titles endpoint (~3.7x smaller than /api/bookshelf)
      // — the same endpoint Cyrisia's own navbar search uses.
      const text = await this.fetchTextChecked(`${this.site}api/titles`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Invalid JSON response from Cyrisia search API.');
      }
      if (!Array.isArray(parsed)) {
        throw new Error('Unexpected response format from Cyrisia search API.');
      }

      const indexed: IndexedItem[] = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const entry = parsed[i];
        const rawName = Array.isArray(entry)
          ? entry[0]
          : entry && typeof entry === 'object'
            ? (entry as { name?: unknown }).name
            : null;
        if (typeof rawName !== 'string') continue;
        const name = rawName.trim();
        if (!name || COMIC_SUFFIX_RE.test(name)) continue;
        indexed.push({
          name,
          lower: name.toLowerCase(),
          folded: foldTitle(name.replace(SUFFIX_RE, '')),
          views: 0,
          order: i,
        });
      }

      this.titlesIndex = indexed;
      this.titlesCacheTime = Date.now();
      return indexed;
    })();

    this.titlesPromise = request;
    try {
      return await request;
    } finally {
      this.titlesPromise = null;
    }
  }

  private toNovelItem(item: BookshelfItem): Plugin.NovelItem {
    const novel: Plugin.NovelItem = {
      name: item.name,
      path: `series/${encodeURIComponent(item.name)}`,
    };
    const firstFile =
      item.epubs && item.epubs.length > 0 ? item.epubs[0] : undefined;
    const cover = this.buildCoverUrl(item.name, firstFile);
    if (cover) {
      novel.cover = cover;
    }
    return novel;
  }

  private sortItems(items: BookshelfItem[], sortKey: string): BookshelfItem[] {
    const list = items.slice();
    switch (sortKey) {
      case 'week':
        return list.sort((a, b) => (b.week || 0) - (a.week || 0));
      case 'updated':
        return list.sort((a, b) => (b.updated || 0) - (a.updated || 0));
      case 'rating':
        return list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
      case 'favorites':
        return list.sort((a, b) => (b.favorites || 0) - (a.favorites || 0));
      case 'count':
        return list.sort((a, b) => (b.count || 0) - (a.count || 0));
      case 'title':
        return list.sort((a, b) => a.name.localeCompare(b.name));
      case 'views':
      default:
        return list.sort((a, b) => (b.views || 0) - (a.views || 0));
    }
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;

    if (showLatestNovels) {
      const url = `${this.site}api/account/catalog/recent?days=60&limit=${PAGE_SIZE}&offset=${offset}&type=webnovel`;
      const body = await this.fetchTextChecked(url);
      let data: RecentResponse;
      try {
        data = JSON.parse(body) as RecentResponse;
      } catch {
        throw new Error('Invalid JSON response from Cyrisia updates API.');
      }
      const list = (data && data.series) || [];
      return list
        .filter(
          item =>
            item &&
            typeof item.name === 'string' &&
            item.name.trim().length > 0 &&
            (!item.content_type || item.content_type === 'webnovel'),
        )
        .map(item => {
          const name = item.name as string;
          const novel: Plugin.NovelItem = {
            name,
            path: `series/${encodeURIComponent(name)}`,
          };
          const cover = this.buildCoverUrl(name, item.cover_volume);
          if (cover) novel.cover = cover;
          return novel;
        });
    }

    const items = await this.getWebNovels();
    const sortKey = filters?.sort?.value || 'views';
    const sorted = this.sortItems(items, sortKey);
    return sorted
      .slice(offset, offset + PAGE_SIZE)
      .map(item => this.toNovelItem(item));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const rawTerm = String(searchTerm || '').trim();
    if (!rawTerm) return [];

    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;
    const lowerTerm = rawTerm.toLowerCase();
    const foldedTerm = foldTitle(rawTerm.replace(SUFFIX_RE, ''));
    const tokens = tokenize(rawTerm);

    const index = await this.getSearchIndex();
    const scored: { item: IndexedItem; score: number }[] = [];

    for (const item of index) {
      let score = 0;
      if (
        item.lower === lowerTerm ||
        (foldedTerm.length >= 2 && item.folded === foldedTerm)
      ) {
        score = 4;
      } else if (
        item.lower.indexOf(lowerTerm) === 0 ||
        (foldedTerm.length >= 2 && item.folded.indexOf(foldedTerm) === 0)
      ) {
        score = 3;
      } else if (
        item.lower.indexOf(lowerTerm) !== -1 ||
        (foldedTerm.length >= 2 && item.folded.indexOf(foldedTerm) !== -1)
      ) {
        score = 2;
      } else if (tokens.length >= 2) {
        let allMatch = true;
        for (const token of tokens) {
          if (item.lower.indexOf(token) === -1) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) score = 1;
      }

      if (score > 0) {
        scored.push({ item, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.item.views !== a.item.views) return b.item.views - a.item.views;
      return a.item.order - b.item.order;
    });

    return scored.slice(offset, offset + PAGE_SIZE).map(entry => {
      const novel: Plugin.NovelItem = {
        name: entry.item.name,
        path: `series/${encodeURIComponent(entry.item.name)}`,
      };
      const cover = this.buildCoverUrl(entry.item.name, entry.item.coverFile);
      if (cover) {
        novel.cover = cover;
      }
      return novel;
    });
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const normalizedPath = this.normalizePath(novelPath);
    if (!normalizedPath) {
      throw new Error(`Invalid Cyrisia series path: ${novelPath}`);
    }
    const seriesPath =
      normalizedPath.indexOf('series/') === 0
        ? normalizedPath
        : `series/${normalizedPath}`;
    const seriesUrl = `${this.site}${seriesPath}`;
    const html = await this.fetchTextChecked(seriesUrl);
    const $ = loadCheerio(html);

    const fallbackName = safeDecode(seriesPath.replace(/^series\//, ''));
    const title = $('h1.sh-title').first().text().trim() || fallbackName;
    const novel: Plugin.SourceNovel = {
      path: seriesPath,
      name: title,
      status: NovelStatus.Unknown,
    };

    const coverSrc = $('img.sh-cover').first().attr('src');
    if (coverSrc && coverSrc.trim()) {
      novel.cover = this.toAbsoluteUrl(coverSrc);
    }

    const summary = $('.series-meta .synopsis-trunc, .series-meta p')
      .first()
      .text()
      .trim();
    if (summary) {
      novel.summary = summary;
    }

    const genres: string[] = [];
    const seenGenres: Record<string, boolean> = {};
    $('.meta-chips .meta-chip').each((_, el) => {
      const chip = $(el).text().trim();
      if (!chip || seenGenres[chip]) return;
      seenGenres[chip] = true;
      genres.push(chip);
    });
    if (genres.length > 0) {
      novel.genres = genres.join(', ');
    }

    const ratingText = $('.sh-rate-val b').first().text().trim();
    if (ratingText) {
      const parsedRating = parseFloat(ratingText);
      if (isFinite(parsedRating) && parsedRating > 0) {
        // Cyrisia rates out of 10; LNReader expects 0–5.
        novel.rating = Math.round((parsedRating / 2) * 100) / 100;
      }
    }
    const ratingCountText = $('.sh-rate-val .sh-n').first().text();
    const countMatch = ratingCountText.match(/\((\d+)\)/);
    if (countMatch) {
      novel.ratingCount = parseInt(countMatch[1], 10);
    }

    const info: { label: string; value: string }[] = [];
    const chapterCount = $('.sh-count').first().text().trim();
    if (chapterCount) {
      info.push({ label: 'Chapters', value: chapterCount });
    }
    const updatedText = $('.sh-upd time').first().text().trim();
    if (updatedText) {
      info.push({ label: 'Last Updated', value: updatedText });
    }
    const viewsText = $('.sh-stat[title="views"]').first().text().trim();
    if (viewsText) {
      info.push({ label: 'Views', value: viewsText });
    }
    if (info.length > 0) {
      novel.info = info;
    }

    const chapters: Plugin.ChapterItem[] = [];
    const chDataRaw = $('script#ch-data').html();
    if (chDataRaw) {
      let chData: ChapterData | null = null;
      try {
        chData = JSON.parse(chDataRaw) as ChapterData;
      } catch {
        chData = null;
      }
      if (chData && Array.isArray(chData.rows)) {
        const seriesName = chData.series || title;
        const rows = chData.rows;
        if (
          rows.length > 0 &&
          typeof rows[0][0] === 'string' &&
          /\.epub$/i.test(rows[0][0])
        ) {
          throw new Error(
            'Cyrisia EPUB light novel volumes are not supported yet; only web novels (.txt chapters) can be read in LNReader.',
          );
        }
        if (
          rows.length > 0 &&
          typeof rows[0][0] === 'string' &&
          /\.(cbz|cbr)$/i.test(rows[0][0])
        ) {
          throw new Error(
            'Cyrisia comics (.cbz/.cbr) are not supported in LNReader; try the web novel version if available.',
          );
        }
        rows.forEach((row, index) => {
          const file = row && row[0];
          if (!file || !/\.txt$/i.test(file)) return;
          const label = (row[1] || file.replace(/\.txt$/i, '')).trim();
          const releaseTime = parseReleaseDate(row[2]);
          chapters.push({
            name: label,
            path: `read/${encodeURIComponent(seriesName)}/${encodeURIComponent(
              file,
            )}`,
            releaseTime,
            chapterNumber: index + 1,
          });
        });
      }
    }

    if (chapters.length === 0) {
      const hasEpubLinks = $('a[href*="/read/"][href$=".epub"]').length > 0;
      if (hasEpubLinks) {
        throw new Error(
          'Cyrisia EPUB light novel volumes are not supported yet; only web novels (.txt chapters) can be read in LNReader.',
        );
      }
      const hasComicLinks =
        $('a[href*="/read/"][href$=".cbz"], a[href*="/read/"][href$=".cbr"]')
          .length > 0 || $('.skind-comic').length > 0;
      if (hasComicLinks) {
        throw new Error(
          'Cyrisia comics (.cbz/.cbr) are not supported in LNReader; try the web novel version if available.',
        );
      }
      const seenPaths: Record<string, boolean> = {};
      $('a[href*="/read/"]').each((_, el) => {
        const href = $(el).attr('href') || '';
        if (!/\.txt(?:[?#]|$)/i.test(href)) return;
        const path = this.normalizePath(href);
        if (!path || seenPaths[path]) return;
        seenPaths[path] = true;
        const name = $(el).text().trim() || `Chapter ${chapters.length + 1}`;
        chapters.push({
          name,
          path,
          chapterNumber: chapters.length + 1,
        });
      });
    }

    novel.chapters = chapters;
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const normalizedPath = this.normalizePath(chapterPath);
    if (!normalizedPath) {
      throw new Error(`Invalid Cyrisia chapter path: ${chapterPath}`);
    }
    const chapterUrl = `${this.site}${normalizedPath}`;
    const html = await this.fetchTextChecked(chapterUrl);
    const $ = loadCheerio(html);

    const article = $('article#ch-text, article.ch-text').first();
    if (!article.length) {
      throw new Error('No readable chapter content found on Cyrisia.');
    }

    article.find('script, style, template, .cy-slot, .ch-end').remove();
    article.find('img').each((_, img) => {
      const el = $(img);
      const src = el.attr('data-src') || el.attr('src');
      if (src) {
        el.attr('src', this.toAbsoluteUrl(src));
      }
      el.removeAttr('data-src');
    });

    const content = (article.html() || '').trim();
    if (
      !content ||
      (!article.text().trim() && article.find('img').length === 0)
    ) {
      throw new Error('No readable chapter content found on Cyrisia.');
    }

    return content;
  }

  resolveUrl = (path: string): string => {
    return `${this.site}${this.normalizePath(path)}`;
  };
}

export default new Cyrisia();
