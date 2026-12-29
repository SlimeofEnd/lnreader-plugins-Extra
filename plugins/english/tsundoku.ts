import { load as loadCheerio } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { NovelStatus } from '@libs/novelStatus';
import { Plugin } from '@/types/plugin';

const BASE_URL = 'https://tsundoku-otaku.github.io';
const GETTING_STARTED_PATH = '/docs/guides/getting-started';

const HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

function toAbsoluteUrl(urlOrPath: string): string {
  const raw = (urlOrPath || '').trim();
  if (!raw) {
    return '';
  }
  if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) {
    return raw;
  }
  if (raw.indexOf('//') === 0) {
    return 'https:' + raw;
  }
  if (raw.charAt(0) === '/') {
    return BASE_URL + raw;
  }
  return BASE_URL + '/' + raw;
}

function toRelativePath(urlOrPath: string): string {
  const raw = (urlOrPath || '').trim();
  if (!raw) {
    return '';
  }
  if (raw.indexOf(BASE_URL) === 0) {
    const rest = raw.slice(BASE_URL.length);
    return rest || '/';
  }
  if (raw.charAt(0) === '/') {
    return raw;
  }
  if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) {
    return raw;
  }
  return '/' + raw;
}

function isChallengeBody(status: number, html: string): boolean {
  if (status === 403 || status === 429 || status === 503) {
    if (
      /cf-browser-verification|just a moment|attention required|__cf_chl|captcha/i.test(
        html,
      )
    ) {
      return true;
    }
  }
  return false;
}

async function fetchDocHtml(path: string): Promise<string> {
  const url = toAbsoluteUrl(path);
  const res = await fetchApi(url, { headers: HEADERS });
  const html = await res.text();
  if (isChallengeBody(res.status, html)) {
    throw new Error(
      'Tsundoku Docs blocked automated access (HTTP ' +
        res.status +
        '). Open ' +
        url +
        ' in WebView to verify.',
    );
  }
  if (!res.ok) {
    throw new Error(
      'Failed to load Tsundoku Docs page ' +
        url +
        ' (HTTP ' +
        res.status +
        ').',
    );
  }
  return html;
}

function parseSidebarItems(html: string): Plugin.NovelItem[] {
  const $ = loadCheerio(html);
  const seen: Record<string, boolean> = {};
  const items: Plugin.NovelItem[] = [];

  $('.VPSidebarItem.is-link .VPLink').each(function (_, el) {
    const anchor = $(el);
    const title = anchor.text().replace(/\s+/g, ' ').trim();
    const href = anchor.attr('href') || '';
    const relPath = toRelativePath(href);
    if (!title || !relPath || seen[relPath]) {
      return;
    }
    seen[relPath] = true;
    items.push({
      name: title,
      path: relPath,
    });
  });

  return items;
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

class TsundokuDocs implements Plugin.PluginBase {
  id = 'tsundoku';
  name = 'Tsundoku Docs';
  icon = 'src/en/tsundoku/icon.png';
  site = BASE_URL + '/';
  version = '1.0.0';

  async popularNovels(pageNo: number): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) {
      return [];
    }
    const html = await fetchDocHtml(GETTING_STARTED_PATH);
    return parseSidebarItems(html);
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) {
      return [];
    }
    const html = await fetchDocHtml(GETTING_STARTED_PATH);
    const all = parseSidebarItems(html);
    const query = (searchTerm || '').trim().toLowerCase();
    if (!query) {
      return all;
    }
    const terms = query.split(/\s+/).filter(Boolean);
    return all.filter(function (item) {
      return matchesSearch(item.name + ' ' + item.path, terms);
    });
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const relPath = toRelativePath(novelPath) || GETTING_STARTED_PATH;
    const html = await fetchDocHtml(relPath);
    const $ = loadCheerio(html);

    const ogTitle = (
      $('meta[property="og:title"]').attr('content') || ''
    ).trim();
    const headingTitle = $('main.main h1, .vp-doc h1').first().text().trim();
    const title = ogTitle || headingTitle || relPath;
    const cover = toAbsoluteUrl(
      $('meta[property="og:image"]').attr('content') || '',
    );
    const description = (
      $('meta[property="og:description"]').attr('content') || ''
    ).trim();
    const lastUpdated = (
      $('.VPLastUpdated time').first().attr('datetime') || ''
    ).trim();

    const info: { label: string; value: string }[] = [
      { label: 'Source', value: 'Tsundoku Docs' },
    ];
    if (lastUpdated) {
      info.push({ label: 'Last Updated', value: lastUpdated });
    }

    return {
      path: relPath,
      name: title,
      cover: cover || undefined,
      summary: description || undefined,
      status: NovelStatus.Completed,
      info,
      chapters: [
        {
          name: title,
          path: relPath,
          releaseTime: lastUpdated || undefined,
          chapterNumber: 1,
        },
      ],
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const relPath = toRelativePath(chapterPath) || GETTING_STARTED_PATH;
    const html = await fetchDocHtml(relPath);
    const $ = loadCheerio(html);

    const main = $('main.main').first();
    const container = main.length > 0 ? main : $('.vp-doc').first();
    if (container.length === 0) {
      throw new Error(
        'Could not locate documentation content on ' + toAbsoluteUrl(relPath),
      );
    }

    container.find('script, style').remove();
    container.find('a.header-anchor').remove();

    container.find('a[href]').each(function (_, el) {
      const anchor = $(el);
      const href = anchor.attr('href') || '';
      if (href && href.charAt(0) !== '#') {
        anchor.attr('href', toAbsoluteUrl(href));
      }
    });

    container.find('img[src]').each(function (_, el) {
      const img = $(el);
      const src = img.attr('src') || '';
      if (src && src.indexOf('data:') !== 0) {
        img.attr('src', toAbsoluteUrl(src));
      }
    });

    const styleBlock =
      '<style>svg{width:1em;height:1em;}img.avatar{height:100px;}</style>';
    return styleBlock + (container.html() || '');
  }

  resolveUrl(path: string): string {
    return toAbsoluteUrl(path);
  }
}

export default new TsundokuDocs();
