import { CheerioAPI, load as loadCheerio } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';

const STATUS_MAP: Record<string, string> = {
  連載中: NovelStatus.Ongoing,
  連載: NovelStatus.Ongoing,
  完結済: NovelStatus.Completed,
  完結済み: NovelStatus.Completed,
  完結: NovelStatus.Completed,
  休載中: NovelStatus.OnHiatus,
  休載: NovelStatus.OnHiatus,
  中断: NovelStatus.OnHiatus,
};

const LENGTH_LABELS = ['長編', '短編', '短編集', '自主企画'];

const HEADERS = {
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
};

const MAX_TOC_PAGES = 200;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isWafChallenge(
  status: number,
  wafAction: string | null,
  html: string,
): boolean {
  if (wafAction && /challenge|captcha/i.test(wafAction)) {
    return true;
  }
  if (status === 202 && (!html.trim() || /gokuProps|awsWaf/i.test(html))) {
    return true;
  }
  if (/gokuProps|awsWafCookieDomainList/i.test(html)) {
    return true;
  }
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim().toLowerCase() : '';
  return (
    title.includes('human verification') ||
    title.includes('javascript is disabled') ||
    title.includes('attention required')
  );
}

class NovelUp implements Plugin.PluginBase {
  id = 'novelup';
  name = 'NovelUp+';
  icon = 'src/jp/novelup/icon.png';
  site = 'https://novelup.plus/';
  version = '1.0.2';

  filters = {
    genre: {
      type: FilterTypes.Picker,
      label: 'Genre / Category',
      value: 'all',
      options: [
        { label: '総合 (All)', value: 'all' },
        { label: '異世界ファンタジー (Isekai Fantasy)', value: 'high-fantasy' },
        {
          label: '現代/その他ファンタジー (Modern/Other Fantasy)',
          value: 'low-fantasy',
        },
        { label: 'SF (Sci-Fi)', value: 'sf' },
        { label: '恋愛/ラブコメ (Romance/Rom-Com)', value: 'romance' },
        { label: 'ホラー (Horror)', value: 'horror' },
        { label: 'ミステリー (Mystery)', value: 'mystery' },
        { label: 'エッセイ/評論/コラム (Essay)', value: 'essay' },
        { label: '歴史/時代 (Historical)', value: 'history' },
        { label: '文芸/純文学 (Literature)', value: 'literature' },
        { label: 'ブログ/活動報告 (Blog)', value: 'blog' },
        { label: '現代/青春ドラマ (Drama)', value: 'drama' },
        { label: '詩/短歌 (Poetry)', value: 'poem' },
        { label: 'コメディ/ギャグ (Comedy)', value: 'comedy' },
        { label: '二次創作 (Fan Fiction)', value: 'license' },
        { label: '童話/絵本/その他 (Other)', value: 'others' },
        { label: 'ノベプラオンリー (NovelUp+ Only)', value: 'nuponly' },
        { label: '短編小説 (Short Story)', value: 'short' },
        { label: '短編小説集 (Short Story Collection)', value: 'shorts' },
        { label: '完結作品 (Completed)', value: 'finished' },
      ],
    },
    period: {
      type: FilterTypes.Picker,
      label: 'Ranking Period',
      value: 'day',
      options: [
        { label: '日間 (Daily)', value: 'day' },
        { label: '週間 (Weekly)', value: 'week' },
        { label: '月間 (Monthly)', value: 'month' },
        { label: '年間 (Yearly)', value: 'year' },
        { label: '累計 (All-time)', value: 'millennium' },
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

  private normalizePath(rawUrl: string): string {
    const absolute = this.toAbsoluteUrl(rawUrl);
    return absolute
      .replace(/^https?:\/\/[^/]+\/+/, '')
      .split(/[?#]/)[0]
      .replace(/\/+$/, '');
  }

  private extractStoryId(novelPath: string): string {
    const match = novelPath.match(/(?:^|\/)story\/(\d+)/);
    return match ? match[1] : novelPath.replace(/\D+/g, '');
  }

  private parseShortDate(raw: string): string | null {
    const text = raw.trim();
    const match = text.match(/^(\d{2,4})\/(\d{1,2})\/(\d{1,2})/);
    if (!match) return null;
    const year = match[1].length === 2 ? `20${match[1]}` : match[1];
    const month = match[2].padStart(2, '0');
    const day = match[3].padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private async fetchHtml(
    url: string,
    allowNotFound = false,
  ): Promise<string | null> {
    const response = await fetchApi(url, { headers: HEADERS });
    const wafAction = response.headers?.get
      ? response.headers.get('x-amzn-waf-action')
      : null;
    const body = await response.text();

    if (allowNotFound && response.status === 404) {
      return null;
    }
    if (isWafChallenge(response.status, wafAction, body)) {
      throw new Error(
        'NovelUp+ requires browser verification (AWS WAF). Please open it in WebView and try again.',
      );
    }
    if (response.status === 403) {
      throw new Error(
        'Access blocked by NovelUp+ (HTTP 403). Please try opening in WebView.',
      );
    }
    if (response.status === 404) {
      throw new Error('Content not found on NovelUp+ (HTTP 404).');
    }
    if (response.status === 429) {
      throw new Error('Too many requests (HTTP 429). Please try again later.');
    }
    if (!response.ok) {
      throw new Error(
        `Failed to fetch NovelUp+ page (HTTP ${response.status}).`,
      );
    }
    return body;
  }

  private parseStoryCards($: CheerioAPI): Plugin.NovelItem[] {
    const novels: Plugin.NovelItem[] = [];
    const seen: Record<string, boolean> = {};

    $('.story_card, .sumally').each((_, elem) => {
      const card = $(elem);
      const link = card
        .find('.story_name a, p.story_name a, a[href*="/story/"]')
        .first();
      const href = link.attr('href');
      if (!href || !/\/story\/\d+/.test(href)) return;

      const path = this.normalizePath(href);
      if (!path || seen[path]) return;
      const name = link.text().trim();
      if (!name) return;

      seen[path] = true;
      const novel: Plugin.NovelItem = { name, path };

      const img = card.find('img').first();
      const rawSrc = img.attr('data-src') || img.attr('src');
      if (rawSrc && !/stamp|avatar|icon|logo|badge/i.test(rawSrc)) {
        novel.cover = this.toAbsoluteUrl(rawSrc);
      }

      novels.push(novel);
    });

    return novels;
  }

  private extractTextWithLineBreaks($: CheerioAPI, html: string): string {
    if (!html) return '';
    const wrapper = loadCheerio(`<div>${html}</div>`)('div');
    wrapper.find('script, style').remove();
    wrapper.find('br').replaceWith('\n');
    wrapper.find('p').each((_, p) => {
      $(p).append('\n');
    });
    return wrapper
      .text()
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private isEmptyParagraphHtml(fragment: string): boolean {
    if (/<(?:img|hr|svg|audio|video|iframe)\b/i.test(fragment)) {
      return false;
    }
    const stripped = fragment
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;|&#160;|&#x0*a0;/gi, ' ')
      .trim();
    return stripped.length === 0;
  }

  private splitInlineHtmlIntoParagraphs(html: string): string[] {
    if (!html) return [];

    // Normalize all newline encodings (entities, CRLF, Unicode LS/PS/NEL) and `<br>` tags.
    const normalized = html
      .replace(/&#(?:10|x0*a);|&#(?:13|x0*d);/gi, '\n')
      .replace(/\r\n?|\u2028|\u2029|\u0085/g, '\n')
      .replace(/<br\s*\/?>[ \t]*\n?/gi, '\n');

    const lines: string[] = [];
    let current = '';
    let inTag = false;
    let quoteChar = '';
    let rubyDepth = 0;

    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized.charAt(i);
      if (inTag) {
        if (quoteChar) {
          if (ch === quoteChar) quoteChar = '';
          current += ch;
        } else if (ch === '"' || ch === "'") {
          quoteChar = ch;
          current += ch;
        } else if (ch === '\n') {
          current += ' ';
        } else {
          if (ch === '>') inTag = false;
          current += ch;
        }
        continue;
      }

      if (ch === '<') {
        const rest = normalized.slice(i);
        if (/^<ruby\b/i.test(rest)) {
          // Only suppress splitting inside `<ruby>` when a closing tag appears nearby.
          const closeIdx = rest.search(/<\/ruby\s*>/i);
          if (closeIdx !== -1 && closeIdx < 200) {
            rubyDepth += 1;
          }
        } else if (/^<\/ruby\s*>/i.test(rest) && rubyDepth > 0) {
          rubyDepth -= 1;
        }
        inTag = true;
        current += ch;
        continue;
      }

      if (ch === '\n' && rubyDepth === 0) {
        lines.push(current);
        current = '';
        continue;
      }

      current += ch;
    }
    lines.push(current);

    const paragraphs: string[] = [];
    let consecutiveBlank = 0;
    let hasContent = false;

    for (const rawLine of lines) {
      // Preserve Japanese full-width space (\u3000) indentation on content lines.
      const trimmedLine = rawLine.replace(/^[ \t]+|[ \t]+$/g, '');
      if (this.isEmptyParagraphHtml(trimmedLine)) {
        if (hasContent && consecutiveBlank < 2) {
          paragraphs.push('<p><br /></p>');
          consecutiveBlank += 1;
        }
      } else {
        paragraphs.push(`<p>${trimmedLine}</p>`);
        consecutiveBlank = 0;
        hasContent = true;
      }
    }

    // Trim trailing blank spacer paragraphs.
    while (
      paragraphs.length > 0 &&
      paragraphs[paragraphs.length - 1] === '<p><br /></p>'
    ) {
      paragraphs.pop();
    }

    return paragraphs;
  }

  private collectBlockParagraphs(
    $: CheerioAPI,
    containerHtml: string,
  ): string[] {
    const wrapper = loadCheerio(`<div>${containerHtml}</div>`)('div').first();
    const blockTags: Record<string, boolean> = {
      p: true,
      div: true,
      blockquote: true,
      h1: true,
      h2: true,
      h3: true,
      h4: true,
      h5: true,
      h6: true,
      ul: true,
      ol: true,
      table: true,
      figure: true,
      hr: true,
      pre: true,
    };
    const unwrapTags: Record<string, boolean> = {
      p: true,
      div: true,
    };

    const output: string[] = [];
    let inlineBuffer = '';

    const flushInline = () => {
      if (!inlineBuffer) return;
      const paras = this.splitInlineHtmlIntoParagraphs(inlineBuffer);
      for (const p of paras) {
        output.push(p);
      }
      inlineBuffer = '';
    };

    const nodes = wrapper.contents().toArray();
    for (const node of nodes) {
      const nodeEl = $(node);
      if (node.type === 'tag' && node.name) {
        const tagName = node.name.toLowerCase();
        if (blockTags[tagName]) {
          flushInline();
          if (unwrapTags[tagName]) {
            const inner = nodeEl.html() || '';
            const nested = this.collectBlockParagraphs($, inner);
            for (const p of nested) {
              output.push(p);
            }
          } else {
            const outer = $.html(nodeEl);
            if (outer) output.push(outer);
          }
          continue;
        }
        // Unwrap <span> wrappers that span multiple lines or contain <br>/block tags
        // so emitted <p> tags stay balanced and never collapse into one wrapper.
        if (tagName === 'span') {
          const inner = nodeEl.html() || '';
          const hasLineBreaks =
            /<br\b|<p\b|<div\b|&#(?:10|13|x0*[ad]);|[\r\n\u2028\u2029\u0085]/i.test(
              inner,
            );
          if (hasLineBreaks && !/<ruby\b/i.test(inner.slice(0, 10))) {
            flushInline();
            const nested = this.collectBlockParagraphs($, inner);
            for (const p of nested) {
              output.push(p);
            }
            continue;
          }
        }
      }
      const serialized = $.html(nodeEl);
      if (serialized) inlineBuffer += serialized;
    }
    flushInline();

    return output;
  }

  private formatRichSection($: CheerioAPI, selector: string): string {
    const section = $(selector).first();
    if (!section.length) return '';

    const clone = section.clone();
    clone.find('script, style').remove();
    clone.find('img').each((_, img) => {
      const el = $(img);
      const src = el.attr('data-src') || el.attr('src');
      if (src) {
        el.attr('src', this.toAbsoluteUrl(src));
      }
      el.removeAttr('data-src');
      el.removeAttr('loading');
    });

    const plainText = clone.text().trim();
    const hasImages = clone.find('img').length > 0;
    if (!plainText && !hasImages) return '';

    const rawHtml = clone.html() || '';
    const paragraphs = this.collectBlockParagraphs($, rawHtml);
    return paragraphs.join('\n');
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = pageNo > 0 ? pageNo : 1;
    let url: string;

    if (showLatestNovels) {
      url = `${this.site}search?p=${page}`;
    } else {
      const genre = filters?.genre?.value || 'all';
      const period = filters?.period?.value || 'day';
      url = `${this.site}ranking/${encodeURIComponent(genre)}/${encodeURIComponent(period)}${
        page > 1 ? `?p=${page}` : ''
      }`;
    }

    const html = await this.fetchHtml(url, page > 1);
    if (!html) return [];
    const $ = loadCheerio(html);
    return this.parseStoryCards($);
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = searchTerm.trim();
    if (!term) return [];
    const page = pageNo > 0 ? pageNo : 1;
    const url = `${this.site}search?q=${encodeURIComponent(term)}&search[story]=1&p=${page}`;

    const html = await this.fetchHtml(url, page > 1);
    if (!html) return [];
    const $ = loadCheerio(html);
    return this.parseStoryCards($);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const storyId = this.extractStoryId(novelPath);
    if (!storyId) {
      throw new Error(`Invalid NovelUp+ story path: ${novelPath}`);
    }

    const normalizedPath = `story/${storyId}`;
    const storyUrl = `${this.site}${normalizedPath}`;
    const html = await this.fetchHtml(storyUrl);
    if (!html) {
      throw new Error(`Story not found: ${storyUrl}`);
    }

    const $ = loadCheerio(html);
    const novel: Plugin.SourceNovel = {
      path: normalizedPath,
      name:
        $('h1.storyTitle').first().text().trim() ||
        $('h1').first().text().trim() ||
        'Untitled',
    };

    const ogImage = $('meta[property="og:image"]').attr('content');
    if (ogImage && ogImage.trim()) {
      novel.cover = this.toAbsoluteUrl(ogImage);
    }

    const author =
      $('a.storyAuthor').first().text().trim() ||
      $('a[href*="/user/"][href$="/profile"]').first().text().trim();
    if (author) {
      novel.author = author;
    }

    const synopsisHtml = $('div.novel_synopsis').first().html() || '';
    const summary = this.extractTextWithLineBreaks($, synopsisHtml);
    if (summary) {
      novel.summary = summary;
    }

    const genres: string[] = [];
    const genreSeen: Record<string, boolean> = {};
    const addGenre = (raw: string) => {
      const value = raw.trim();
      if (!value || genreSeen[value]) return;
      genreSeen[value] = true;
      genres.push(value);
    };

    let status: string = NovelStatus.Unknown;
    $('.state_lamp span').each((_, span) => {
      const text = $(span).text().trim();
      if (!text) return;
      if (STATUS_MAP[text]) {
        status = STATUS_MAP[text];
      } else if (LENGTH_LABELS.indexOf(text) === -1) {
        addGenre(text);
      }
    });
    novel.status = status;

    const info: { label: string; value: string }[] = [];
    $('table.storyMeta tr').each((_, row) => {
      const label = $(row).find('th').first().text().trim();
      const cell = $(row).find('td').first();
      if (!label || !cell.length) return;

      if (label.includes('タグ')) {
        const anchors = cell.find('a');
        if (anchors.length > 0) {
          anchors.each((__, a) => addGenre($(a).text()));
        } else {
          cell
            .text()
            .split(/\s+/)
            .forEach(tag => addGenre(tag));
        }
      } else if (label.includes('セルフレイティング')) {
        cell
          .contents()
          .toArray()
          .forEach(node => {
            const text = $(node).text().trim();
            if (text && !/なし/.test(text)) {
              addGenre(text);
            }
          });
      } else if (label.includes('文字数')) {
        const value = cell.text().trim();
        if (value) info.push({ label: 'Characters', value });
      } else if (label.includes('応援ポイント')) {
        const value = cell.text().trim();
        if (value) info.push({ label: 'Support Points', value });
      } else if (label.includes('初掲載日')) {
        const value = cell.text().trim();
        if (value) info.push({ label: 'First Published', value });
      } else if (label.includes('最終更新日')) {
        const value = cell.text().trim();
        if (value) info.push({ label: 'Last Updated', value });
      }
    });

    if (genres.length > 0) {
      novel.genres = genres.join(', ');
    }
    if (info.length > 0) {
      novel.info = info;
    }

    // Determine total TOC pages (100 episodes per page)
    let lastPage = 1;
    $('ul.pagination a[href*="p="], a[href*="?p="]').each((_, a) => {
      const href = $(a).attr('href') || '';
      const match = href.match(/[?&]p=(\d+)/);
      if (match) {
        const pageNum = parseInt(match[1], 10);
        if (pageNum > lastPage) lastPage = pageNum;
      }
    });

    if (lastPage === 1) {
      const totalEpText = $('p.totalEpisode').text();
      const totalMatch = totalEpText.match(/([\d,]+)\s*話/);
      if (totalMatch) {
        const totalEps = parseInt(totalMatch[1].replace(/,/g, ''), 10);
        if (totalEps > 100) {
          lastPage = Math.ceil(totalEps / 100);
        }
      }
    }
    lastPage = Math.min(lastPage, MAX_TOC_PAGES);

    const chapters: Plugin.ChapterItem[] = [];
    const seenChapters: Record<string, boolean> = {};

    const collectEpisodes = (pageDoc: CheerioAPI) => {
      pageDoc('div.episodeList div.episodeListItem').each((_, itemEl) => {
        const item = pageDoc(itemEl);
        if (item.hasClass('chapter')) return;

        const link = item
          .find('a.episodeTitle[href], a[href*="/story/"]')
          .first();
        const href = link.attr('href') || '';
        if (!href || !new RegExp(`/story/${storyId}/\\d+`).test(href)) return;
        if (href.includes('/comment')) return;

        const path = this.normalizePath(href);
        if (!path || seenChapters[path]) return;
        seenChapters[path] = true;

        const rawTitle = link.text().trim();
        const dataNumber = (link.attr('data-number') || '').trim();
        const name =
          dataNumber && rawTitle.indexOf(dataNumber) !== 0
            ? `${dataNumber} ${rawTitle}`.trim()
            : rawTitle || dataNumber || `Episode ${chapters.length + 1}`;

        const rawDate = item.find('p.publishDate').text().trim();
        const releaseTime = this.parseShortDate(rawDate);

        chapters.push({
          name,
          path,
          releaseTime,
          chapterNumber: chapters.length + 1,
        });
      });
    };

    collectEpisodes($);

    for (let page = 2; page <= lastPage; page += 1) {
      const pageHtml = await this.fetchHtml(`${storyUrl}?p=${page}`, true);
      if (!pageHtml) break;
      const $page = loadCheerio(pageHtml);
      collectEpisodes($page);
    }

    novel.chapters = chapters;
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const normalizedPath = this.normalizePath(chapterPath);
    const chapterUrl = `${this.site}${normalizedPath}`;
    const html = await this.fetchHtml(chapterUrl);
    if (!html) {
      throw new Error(`Chapter not found: ${chapterUrl}`);
    }

    const $ = loadCheerio(html);
    const parts: string[] = [];

    const title = $('.episode_title h1, .episode_title').first().text().trim();
    if (title) {
      parts.push(`<h2>${escapeHtml(title)}</h2>`);
    }

    const foreword = this.formatRichSection($, 'div.novel_foreword');
    if (foreword) {
      parts.push(foreword);
      parts.push('<hr />');
    }

    const body =
      this.formatRichSection($, 'p#episode_content') ||
      this.formatRichSection($, '#episode_content') ||
      this.formatRichSection($, 'div.content');

    if (!body) {
      throw new Error('No readable chapter content found on NovelUp+.');
    }
    parts.push(body);

    const afterword = this.formatRichSection($, 'div.novel_afterword');
    if (afterword) {
      parts.push('<hr />');
      parts.push(afterword);
    }

    return parts.join('\n');
  }

  resolveUrl = (path: string): string => {
    return `${this.site}${this.normalizePath(path)}`;
  };
}

export default new NovelUp();
