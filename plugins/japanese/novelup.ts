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
  version = '1.1.0';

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
    tag: {
      type: FilterTypes.TextInput,
      label: 'Search by Tag (タグ検索)',
      value: '',
    },
    popularTag: {
      type: FilterTypes.Picker,
      label: 'Popular Tag (人気タグ)',
      value: 'none',
      options: [
        { label: 'None (使用しない)', value: 'none' },
        {
          label: 'ノベプラオンリー (NovelUp+ Only)',
          value: 'ノベプラオンリー',
        },
        { label: 'オリジナル小説 (Original)', value: 'オリジナル小説' },
        { label: '男主人公 (Male Protagonist)', value: '男主人公' },
        { label: '女主人公 (Female Protagonist)', value: '女主人公' },
        { label: '転生／転移 (Reincarnation/Isekai)', value: '転生／転移' },
        {
          label: '異世界ファンタジー (Isekai Fantasy)',
          value: '異世界ファンタジー',
        },
        {
          label: '現代ファンタジー (Modern Fantasy)',
          value: '現代ファンタジー',
        },
        {
          label: 'アクション／バトル (Action/Battle)',
          value: 'アクション／バトル',
        },
        { label: '日常 (Slice of Life)', value: '日常' },
        { label: '戦記 (Military/War)', value: '戦記' },
        { label: 'ざまぁ (Zamaa/Revenge)', value: 'ざまぁ' },
        { label: '一話完結 (One-shot)', value: '一話完結' },
        { label: 'R15', value: 'R15' },
        { label: '残酷描写あり (Cruel Depictions)', value: '残酷描写あり' },
        { label: '暴力描写あり (Violence)', value: '暴力描写あり' },
        { label: '性的表現あり (Sexual Content)', value: '性的表現あり' },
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

  private extractNodeTextWithLineBreaks(
    $: CheerioAPI,
    rootNode: unknown,
  ): string {
    const blockTags: Record<string, boolean> = {
      p: true,
      div: true,
      li: true,
      h1: true,
      h2: true,
      h3: true,
      h4: true,
      h5: true,
      h6: true,
      blockquote: true,
      tr: true,
    };
    const skipTags: Record<string, boolean> = {
      script: true,
      style: true,
      noscript: true,
    };
    const parts: string[] = [];

    const walk = (container: ReturnType<CheerioAPI>) => {
      const nodes = container.contents().toArray() as {
        type?: string;
        name?: string;
        tagName?: string;
        data?: string;
      }[];
      for (const node of nodes) {
        if (node.type === 'text') {
          parts.push(
            typeof node.data === 'string' ? node.data : $(node as never).text(),
          );
          continue;
        }
        if (node.type !== 'tag') continue;
        const tagName = (node.tagName || node.name || '').toLowerCase();
        if (skipTags[tagName]) continue;
        if (tagName === 'br') {
          parts.push('\n');
          continue;
        }
        walk($(node as never));
        if (blockTags[tagName]) {
          parts.push('\n');
        }
      }
    };

    walk(rootNode as ReturnType<CheerioAPI>);
    return parts
      .join('')
      .replace(/&#(?:10|x0*a);|&#(?:13|x0*d);/gi, '\n')
      .replace(/\r\n?|\u2028|\u2029|\u0085/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private isEmptyParagraphHtml(fragment: string): boolean {
    if (/<(?:img|hr|svg|audio|video|iframe)\b/i.test(fragment)) {
      return false;
    }
    const stripped = fragment
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;|&#160;|&#x0*a0;|\u00a0/gi, ' ')
      .trim();
    return stripped.length === 0;
  }

  private buildSafeAttrs(
    el: ReturnType<CheerioAPI>,
    allowed: string[],
  ): string {
    let attrs = '';
    for (const name of allowed) {
      const val = el.attr(name);
      if (typeof val === 'string' && val.length > 0) {
        attrs += ` ${name}="${escapeHtml(val)}"`;
      }
    }
    return attrs;
  }

  private buildImgTag(el: ReturnType<CheerioAPI>): string {
    const rawSrc = el.attr('data-src') || el.attr('src');
    if (!rawSrc) return '';
    const src = this.toAbsoluteUrl(rawSrc);
    const alt = el.attr('alt');
    const altAttr = typeof alt === 'string' ? ` alt="${escapeHtml(alt)}"` : '';
    return `<img src="${escapeHtml(src)}"${altAttr}>`;
  }

  private splitInlineHtmlIntoLines(html: string): string[] {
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

    return lines;
  }

  private hasHtmlLineBreak(html: string): boolean {
    return /<br\b|<p\b|<div\b|&#(?:10|13|x0*[ad]);|[\r\n\u2028\u2029\u0085]/i.test(
      html,
    );
  }

  /**
   * Walks DOM nodes via `contents().toArray()` and reads raw text from `node.data`
   * (never calling `.clone()`, `.html()`, or `$.html()`).
   *
   * Jsoup-backed runtimes (such as Tadami) serialize `Element.html()` and
   * `Element.outerHtml()` with `prettyPrint(true)`, collapsing raw `\n` inside
   * `<p id="episode_content">` into single spaces, whereas `TextNode.wholeText`
   * (exposed via `node.data`) preserves every raw newline verbatim.
   */
  private serializeInlineNode(
    $: CheerioAPI,
    node: {
      type?: string;
      name?: string;
      tagName?: string;
      data?: string;
    },
  ): string {
    if (node.type === 'text') {
      const raw =
        typeof node.data === 'string' ? node.data : $(node as never).text();
      return escapeHtml(raw);
    }
    if (node.type !== 'tag') return '';

    const tagName = (node.tagName || node.name || '').toLowerCase();
    if (
      !tagName ||
      tagName === 'script' ||
      tagName === 'style' ||
      tagName === 'noscript'
    ) {
      return '';
    }

    const nodeEl = $(node as never);
    if (tagName === 'br') return '<br />';
    if (tagName === 'hr') return '<hr />';
    if (tagName === 'img') return this.buildImgTag(nodeEl);

    const children = nodeEl.contents().toArray() as {
      type?: string;
      name?: string;
      tagName?: string;
      data?: string;
    }[];
    let inner = '';
    for (const child of children) {
      inner += this.serializeInlineNode($, child);
    }

    if (
      tagName === 'ruby' ||
      tagName === 'rb' ||
      tagName === 'rt' ||
      tagName === 'rp' ||
      tagName === 'rtc'
    ) {
      return `<${tagName}>${inner}</${tagName}>`;
    }
    if (tagName === 'a') {
      const rawHref = nodeEl.attr('href');
      const hrefAttr = rawHref
        ? ` href="${escapeHtml(this.toAbsoluteUrl(rawHref))}"`
        : '';
      return `<a${hrefAttr}>${inner}</a>`;
    }
    if (tagName === 'span') {
      if (this.hasHtmlLineBreak(inner)) {
        return inner;
      }
      return `<span${this.buildSafeAttrs(nodeEl, ['class'])}>${inner}</span>`;
    }
    const inlineTags: Record<string, boolean> = {
      b: true,
      strong: true,
      i: true,
      em: true,
      u: true,
      s: true,
      del: true,
      ins: true,
      sup: true,
      sub: true,
      small: true,
      mark: true,
      code: true,
      kbd: true,
      q: true,
      cite: true,
    };
    if (inlineTags[tagName]) {
      return `<${tagName}>${inner}</${tagName}>`;
    }
    return inner;
  }

  private collectParagraphsFromContainer(
    $: CheerioAPI,
    section: ReturnType<CheerioAPI>,
  ): string[] {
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
    const skipTags: Record<string, boolean> = {
      script: true,
      style: true,
      noscript: true,
    };

    const output: string[] = [];
    let inlineBuffer = '';
    let hasContent = false;
    let consecutiveBlank = 0;

    const pushBlank = () => {
      if (hasContent && consecutiveBlank < 2) {
        output.push('<p><br /></p>');
        consecutiveBlank += 1;
      }
    };

    const pushContent = (html: string) => {
      output.push(html);
      consecutiveBlank = 0;
      hasContent = true;
    };

    const flushInline = (singleBlankBlock = false) => {
      if (!inlineBuffer) return;
      const lines = this.splitInlineHtmlIntoLines(inlineBuffer);
      inlineBuffer = '';

      if (singleBlankBlock) {
        let allEmpty = true;
        for (const rawLine of lines) {
          const trimmedLine = rawLine.replace(/^[ \t]+|[ \t]+$/g, '');
          if (!this.isEmptyParagraphHtml(trimmedLine)) {
            allEmpty = false;
            break;
          }
        }
        if (allEmpty) {
          pushBlank();
          return;
        }
      }

      for (const rawLine of lines) {
        // Preserve Japanese full-width space (\u3000) indentation on content lines.
        const trimmedLine = rawLine.replace(/^[ \t]+|[ \t]+$/g, '');
        if (this.isEmptyParagraphHtml(trimmedLine)) {
          pushBlank();
        } else {
          pushContent(`<p>${trimmedLine}</p>`);
        }
      }
    };

    const serializePreservedBlock = (
      el: ReturnType<CheerioAPI>,
      tagName: string,
    ): string => {
      if (tagName === 'hr') return '<hr />';
      if (tagName === 'pre') {
        const preText = el.text();
        return preText ? `<pre>${escapeHtml(preText)}</pre>` : '';
      }
      const children = el.contents().toArray() as {
        type?: string;
        name?: string;
        tagName?: string;
        data?: string;
      }[];
      let inner = '';
      for (const child of children) {
        if (child.type === 'tag') {
          const childTag = (child.tagName || child.name || '').toLowerCase();
          if (skipTags[childTag]) continue;
          if (
            blockTags[childTag] ||
            childTag === 'li' ||
            childTag === 'tr' ||
            childTag === 'td' ||
            childTag === 'th' ||
            childTag === 'thead' ||
            childTag === 'tbody' ||
            childTag === 'tfoot' ||
            childTag === 'caption' ||
            childTag === 'figcaption'
          ) {
            inner += serializePreservedBlock($(child as never), childTag);
            continue;
          }
        }
        inner += this.serializeInlineNode($, child);
      }
      return inner ? `<${tagName}>${inner}</${tagName}>` : '';
    };

    const walk = (
      container: ReturnType<CheerioAPI>,
      insideUnwrapped = false,
    ) => {
      const nodes = container.contents().toArray() as {
        type?: string;
        name?: string;
        tagName?: string;
        data?: string;
      }[];
      let hasBlockSibling = false;
      for (const n of nodes) {
        if (n.type === 'tag') {
          const nTag = (n.tagName || n.name || '').toLowerCase();
          if (blockTags[nTag]) {
            hasBlockSibling = true;
            break;
          }
        }
      }
      for (const node of nodes) {
        if (node.type === 'text') {
          const raw =
            typeof node.data === 'string' ? node.data : $(node as never).text();
          // Skip formatting whitespace/newlines sitting directly between block siblings
          // (e.g. `</p>\n  <p>`), which are HTML indentation rather than blank paragraphs.
          if (hasBlockSibling && !raw.replace(/[ \t\r\n]+/g, '')) {
            continue;
          }
          inlineBuffer += escapeHtml(raw);
          continue;
        }
        if (node.type !== 'tag') continue;
        const tagName = (node.tagName || node.name || '').toLowerCase();
        if (!tagName || skipTags[tagName]) continue;

        const nodeEl = $(node as never);
        if (blockTags[tagName]) {
          flushInline();
          if (unwrapTags[tagName]) {
            walk(nodeEl, true);
            flushInline(true);
          } else {
            const blockHtml = serializePreservedBlock(nodeEl, tagName);
            if (blockHtml) {
              pushContent(blockHtml);
            }
          }
          continue;
        }

        if (tagName === 'span') {
          const spanChildren = nodeEl.contents().toArray() as {
            type?: string;
            name?: string;
            tagName?: string;
            data?: string;
          }[];
          let spanInner = '';
          let spanHasBlock = false;
          for (const ch of spanChildren) {
            if (ch.type === 'tag') {
              const chTag = (ch.tagName || ch.name || '').toLowerCase();
              if (blockTags[chTag]) {
                spanHasBlock = true;
                break;
              }
            }
            spanInner += this.serializeInlineNode($, ch);
          }
          if (spanHasBlock || this.hasHtmlLineBreak(spanInner)) {
            flushInline();
            walk(nodeEl, insideUnwrapped);
            flushInline();
          } else {
            inlineBuffer += `<span${this.buildSafeAttrs(nodeEl, ['class'])}>${spanInner}</span>`;
          }
          continue;
        }

        inlineBuffer += this.serializeInlineNode($, node);
      }
      if (!insideUnwrapped) {
        flushInline();
      }
    };

    walk(section, false);
    flushInline();

    // Trim trailing blank spacer paragraphs.
    while (output.length > 0 && output[output.length - 1] === '<p><br /></p>') {
      output.pop();
    }

    return output;
  }

  private formatRichSection($: CheerioAPI, selector: string): string {
    const section = $(selector).first();
    if (!section.length) return '';

    const paragraphs = this.collectParagraphsFromContainer($, section);
    return paragraphs.join('\n');
  }

  private normalizeTagQuery(raw: string): string {
    return raw
      .replace(/\u3000/g, ' ')
      .trim()
      .replace(/^(?:#+|tag:\s*)/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private buildTagSearchUrl(tag: string, page: number): string {
    return `${this.site}search?q=${encodeURIComponent(tag)}&search[tag]=1&p=${page}`;
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = pageNo > 0 ? pageNo : 1;
    const rawCustomTag = filters?.tag?.value || '';
    const customTag = this.normalizeTagQuery(rawCustomTag);
    const rawPopularTag = filters?.popularTag?.value || '';
    const popularTag =
      rawPopularTag && rawPopularTag !== 'none'
        ? this.normalizeTagQuery(rawPopularTag)
        : '';
    const selectedTag = customTag || popularTag;

    let url: string;
    if (selectedTag) {
      url = this.buildTagSearchUrl(selectedTag, page);
    } else if (showLatestNovels) {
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
    const raw = searchTerm.replace(/\u3000/g, ' ').trim();
    if (!raw) return [];
    const page = pageNo > 0 ? pageNo : 1;

    let url: string;
    if (/^(?:#|tag:)/i.test(raw)) {
      const tag = this.normalizeTagQuery(raw);
      if (!tag) return [];
      url = this.buildTagSearchUrl(tag, page);
    } else {
      url = `${this.site}search?q=${encodeURIComponent(raw)}&search[story]=1&p=${page}`;
    }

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

    const synopsisEl = $('div.novel_synopsis').first();
    const summary = synopsisEl.length
      ? this.extractNodeTextWithLineBreaks($, synopsisEl)
      : '';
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
