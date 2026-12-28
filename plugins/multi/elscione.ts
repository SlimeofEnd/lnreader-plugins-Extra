import { fetchApi } from '@libs/fetch';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
import { Plugin } from '@/types/plugin';
import { load as loadCheerio } from 'cheerio';

type H5aiItem = {
  href?: string;
  size?: number | string;
  time?: number;
};

type DirEntry = {
  href: string;
  name: string;
  isFolder: boolean;
  size?: number;
};

type ZipEntry = {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
};

const MIRROR_ORIGIN = 'https://server.elsci.one/';
const ORIGINAL_ORIGIN = 'https://server.elscione.com/';

/** Per-entry and whole-chapter caps so a huge EPUB cannot exhaust Hermes RAM. */
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_CHAPTER_HTML = 4 * 1024 * 1024;
const PAGE_SIZE = 30;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_FOLDER_DEPTH = 2;

const SERVERS = [
  { label: 'server.elsci.one (mirror)', value: MIRROR_ORIGIN },
  { label: 'server.elscione.com (original)', value: ORIGINAL_ORIGIN },
] as const;

const COLLECTIONS = [
  {
    label: 'Officially Translated Light Novels (EN)',
    value: '/Officially%20Translated%20Light%20Novels/',
  },
  {
    label: 'LNWNCentral Dump (EN)',
    value: '/LNWNCentral%20Dump/',
  },
  {
    label: 'Books (EN)',
    value: '/Books/',
  },
  {
    label: 'TMW eBook Collection (JP / Multi)',
    value: '/TMW%20eBook%20Collection/',
  },
  {
    label: 'Officially Untranslated Light Novels (JP)',
    value:
      '/%E3%83%A9%E3%82%A4%E3%83%88%E3%83%8E%E3%83%99%E3%83%AB%20-%20Officially%20Untranslated%20Light%20Novels/',
  },
] as const;

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
  83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5,
  5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11,
  11, 12, 12, 13, 13,
];
const CODE_LENGTH_ORDER = [
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

type Huffman = { counts: number[]; symbols: number[] };

const buildHuffman = (lengths: number[]): Huffman => {
  const counts: number[] = [];
  for (let i = 0; i <= 15; i++) counts.push(0);
  for (const length of lengths) counts[length]++;
  counts[0] = 0;
  const offsets: number[] = [0, 0];
  for (let i = 1; i < 15; i++) offsets.push(offsets[i] + counts[i]);
  const symbols: number[] = [];
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]) symbols[offsets[lengths[i]]++] = i;
  }
  return { counts, symbols };
};

const FIXED_LITERALS = (() => {
  const lengths: number[] = [];
  for (let i = 0; i < 288; i++) {
    lengths.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
  }
  return buildHuffman(lengths);
})();
const FIXED_DISTANCES = buildHuffman(new Array<number>(30).fill(5));

/** Raw DEFLATE (RFC 1951) decoder for Hermes (no DecompressionStream). */
const inflate = (input: Uint8Array, expectedSize: number): Uint8Array => {
  if (expectedSize > MAX_DECOMPRESSED_BYTES) {
    throw new Error('Decompressed data exceeded the size limit');
  }
  const initial =
    expectedSize > 0
      ? expectedSize
      : Math.min(Math.max(input.length * 4, 1), MAX_DECOMPRESSED_BYTES);
  let out = new Uint8Array(initial);
  let outPos = 0;
  let inPos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const bits = (n: number): number => {
    while (bitCount < n) {
      if (inPos >= input.length) throw new Error('Unexpected end of data');
      bitBuf |= input[inPos++] << bitCount;
      bitCount += 8;
    }
    const value = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return value;
  };

  const decode = (table: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= bits(1);
      const count = table.counts[len];
      if (code - count < first) return table.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('Invalid Huffman code');
  };

  const ensure = (extra: number) => {
    if (outPos + extra > MAX_DECOMPRESSED_BYTES) {
      throw new Error('Decompressed data exceeded the size limit');
    }
    if (outPos + extra <= out.length) return;
    const grown = new Uint8Array(
      Math.min(
        Math.max(out.length * 2, outPos + extra),
        MAX_DECOMPRESSED_BYTES,
      ),
    );
    grown.set(out);
    out = grown;
  };

  const readBlock = (literals: Huffman, distances: Huffman) => {
    for (;;) {
      const symbol = decode(literals);
      if (symbol < 256) {
        ensure(1);
        out[outPos++] = symbol;
      } else if (symbol === 256) {
        return;
      } else {
        const lengthIndex = symbol - 257;
        if (lengthIndex >= 29) throw new Error('Invalid length symbol');
        const length =
          LENGTH_BASE[lengthIndex] + bits(LENGTH_EXTRA[lengthIndex]);
        const distIndex = decode(distances);
        if (distIndex >= 30) throw new Error('Invalid distance symbol');
        const distance = DIST_BASE[distIndex] + bits(DIST_EXTRA[distIndex]);
        if (distance > outPos) throw new Error('Invalid distance');
        ensure(length);
        for (let i = 0; i < length; i++) {
          out[outPos] = out[outPos - distance];
          outPos++;
        }
      }
    }
  };

  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCount = 0;
      const len = input[inPos] | (input[inPos + 1] << 8);
      inPos += 4;
      ensure(len);
      out.set(input.subarray(inPos, inPos + len), outPos);
      outPos += len;
      inPos += len;
    } else if (type === 1) {
      readBlock(FIXED_LITERALS, FIXED_DISTANCES);
    } else if (type === 2) {
      const literalCount = bits(5) + 257;
      const distanceCount = bits(5) + 1;
      const codeLengthCount = bits(4) + 4;
      const codeLengths: number[] = new Array<number>(19).fill(0);
      for (let i = 0; i < codeLengthCount; i++) {
        codeLengths[CODE_LENGTH_ORDER[i]] = bits(3);
      }
      const codeLengthTable = buildHuffman(codeLengths);
      const lengths: number[] = [];
      while (lengths.length < literalCount + distanceCount) {
        const symbol = decode(codeLengthTable);
        if (symbol < 16) {
          lengths.push(symbol);
        } else {
          let repeat: number;
          let value = 0;
          if (symbol === 16) {
            if (!lengths.length) throw new Error('Invalid repeat');
            value = lengths[lengths.length - 1];
            repeat = 3 + bits(2);
          } else if (symbol === 17) {
            repeat = 3 + bits(3);
          } else {
            repeat = 11 + bits(7);
          }
          for (let i = 0; i < repeat; i++) lengths.push(value);
        }
      }
      readBlock(
        buildHuffman(lengths.slice(0, literalCount)),
        buildHuffman(lengths.slice(literalCount)),
      );
    } else {
      throw new Error('Invalid block type');
    }
  }
  return out.subarray(0, outPos);
};

const decodeUtf8 = (bytes: Uint8Array): string => {
  const parts: string[] = [];
  let codes: number[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      codes.push(b);
      i += 1;
    } else if (b < 0xe0) {
      codes.push(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if (b < 0xf0) {
      codes.push(
        ((b & 0x0f) << 12) |
          ((bytes[i + 1] & 0x3f) << 6) |
          (bytes[i + 2] & 0x3f),
      );
      i += 3;
    } else {
      const surrogate =
        (((b & 0x07) << 18) |
          ((bytes[i + 1] & 0x3f) << 12) |
          ((bytes[i + 2] & 0x3f) << 6) |
          (bytes[i + 3] & 0x3f)) -
        0x10000;
      codes.push(0xd800 + (surrogate >> 10), 0xdc00 + (surrogate & 0x3ff));
      i += 4;
    }
    if (codes.length >= 1024) {
      parts.push(String.fromCharCode.apply(undefined, codes));
      codes = [];
    }
  }
  if (codes.length) parts.push(String.fromCharCode.apply(undefined, codes));
  return parts.join('');
};

/** Minimal read-only ZIP reader (central directory, stored/deflate). */
class ZipArchive {
  private entries: Record<string, ZipEntry> = {};
  private view: DataView;

  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let eocd = bytes.length - 22;
    while (eocd >= 0 && this.view.getUint32(eocd, true) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('Downloaded file is not a valid EPUB/ZIP.');
    const count = this.view.getUint16(eocd + 10, true);
    let pos = this.view.getUint32(eocd + 16, true);
    for (let i = 0; i < count; i++) {
      if (this.view.getUint32(pos, true) !== 0x02014b50) break;
      const nameLength = this.view.getUint16(pos + 28, true);
      const extraLength = this.view.getUint16(pos + 30, true);
      const commentLength = this.view.getUint16(pos + 32, true);
      const name = decodeUtf8(bytes.subarray(pos + 46, pos + 46 + nameLength));
      this.entries[name] = {
        method: this.view.getUint16(pos + 10, true),
        compressedSize: this.view.getUint32(pos + 20, true),
        uncompressedSize: this.view.getUint32(pos + 24, true),
        offset: this.view.getUint32(pos + 42, true),
      };
      pos += 46 + nameLength + extraLength + commentLength;
    }
  }

  readText(name: string): string | undefined {
    const entry = this.entries[name];
    if (!entry) return undefined;
    const nameLength = this.view.getUint16(entry.offset + 26, true);
    const extraLength = this.view.getUint16(entry.offset + 28, true);
    const start = entry.offset + 30 + nameLength + extraLength;
    const data = this.bytes.subarray(start, start + entry.compressedSize);
    if (
      (entry.method === 0 ? data.length : entry.uncompressedSize) >
      MAX_DECOMPRESSED_BYTES
    ) {
      throw new Error('EPUB entry exceeded the size limit.');
    }
    const raw =
      entry.method === 0 ? data : inflate(data, entry.uncompressedSize);
    return decodeUtf8(raw);
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getHeader(headers: unknown, targetName: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const h = headers as {
    get?: (name: string) => string | null;
    [key: string]: unknown;
  };
  if (typeof h.get === 'function') {
    const value = h.get(targetName);
    if (value !== null && value !== undefined) return String(value);
  }
  const lower = targetName.toLowerCase();
  for (const key in h) {
    if (
      Object.prototype.hasOwnProperty.call(h, key) &&
      key.toLowerCase() === lower &&
      typeof h[key] === 'string'
    ) {
      return h[key] as string;
    }
  }
  return null;
}

function resolveZipPath(base: string, href: string): string {
  const parts = base.split('/');
  parts.pop();
  const segments = href.split('#')[0].split('?')[0].split('/');
  for (const segment of segments) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return safeDecode(parts.join('/'));
}

function isCloudflareChallenge(
  status: number,
  cfMitigated: string | null,
  body: string,
): boolean {
  if (cfMitigated && /challenge/i.test(cfMitigated)) return true;
  if (
    /window\._cf_chl_opt\s*=|id=["'](?:cf-challenge|challenge-form)|<title[^>]*>\s*(?:Just a moment|Making sure you|Attention Required[^<]*Cloudflare)/i.test(
      body,
    )
  ) {
    return true;
  }
  if (status === 403 || status === 503) {
    if (/cloudflare|sorry, you have been blocked/i.test(body)) {
      return true;
    }
  }
  return false;
}

function isAllowedOriginUrl(url: string): boolean {
  return url.indexOf(MIRROR_ORIGIN) === 0 || url.indexOf(ORIGINAL_ORIGIN) === 0;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

class Elscione implements Plugin.PluginBase {
  id = 'elscione';
  name = 'Elscione';
  icon = 'src/multi/elscione/icon.png';
  site = MIRROR_ORIGIN;
  version = '1.1.0';

  private dirCache: Record<string, { at: number; items: DirEntry[] }> = {};
  private activeOrigin = MIRROR_ORIGIN;

  filters = {
    collection: {
      type: FilterTypes.Picker,
      label: 'Collection',
      value: COLLECTIONS[0].value,
      options: [...COLLECTIONS],
    },
    server: {
      type: FilterTypes.Picker,
      label: 'Server',
      value: MIRROR_ORIGIN,
      options: [...SERVERS],
    },
  } satisfies Filters;

  private normalizeOrigin(raw?: string): string {
    if (raw === ORIGINAL_ORIGIN || raw === MIRROR_ORIGIN) return raw;
    return this.activeOrigin || this.site;
  }

  private encodeHref(rawPath: string, parentDirHref?: string): string {
    const cleanRaw = rawPath.trim().split(/[?#]/)[0];
    if (!cleanRaw || cleanRaw.indexOf('//') === 0) return '';
    if (
      /^[a-z][a-z0-9+.-]*:/i.test(cleanRaw) &&
      !isAllowedOriginUrl(cleanRaw)
    ) {
      return '';
    }

    const trailingSlash = /\/$/.test(cleanRaw);
    const isAbsolute =
      isAllowedOriginUrl(cleanRaw) || cleanRaw.charAt(0) === '/';

    let pathOnly = cleanRaw.replace(/^https?:\/\/[^/]+\/+/i, '');
    if (!isAbsolute && parentDirHref) {
      const base = parentDirHref.replace(/\/+$/, '');
      pathOnly = `${base}/${pathOnly.replace(/^\.\//, '')}`;
    }

    const cleaned = pathOnly.replace(/^\/+|\/+$/g, '');
    if (!cleaned) return '/';

    const parts = cleaned.split('/');
    const resolved: string[] = [];
    for (const seg of parts) {
      const decoded = safeDecode(seg);
      if (!decoded || decoded === '.') continue;
      if (decoded === '..') return '';
      if (decoded.indexOf('\\') !== -1 || decoded.indexOf('/') !== -1) {
        return '';
      }
      resolved.push(encodeURIComponent(decoded));
    }
    if (resolved.length === 0) return '/';
    return `/${resolved.join('/')}${trailingSlash ? '/' : ''}`;
  }

  private normalizeRelativePath(rawPath: string): string {
    return this.encodeHref(rawPath).replace(/^\/+/, '');
  }

  private isSafeChildHref(href: string, parentDirHref: string): boolean {
    if (!href || href.indexOf('//') === 0) return false;
    const decodedParent = safeDecode(parentDirHref);
    const decodedHref = safeDecode(href);
    if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(decodedHref)) return false;
    if (decodedHref.indexOf(decodedParent) !== 0) return false;
    const rest = decodedHref.slice(decodedParent.length).replace(/\/$/, '');
    return rest.length > 0 && rest.indexOf('/') === -1;
  }

  private entryNameFromHref(href: string): string {
    const clean = href.split(/[?#]/)[0].replace(/\/$/, '');
    const idx = clean.lastIndexOf('/');
    const base = safeDecode(idx >= 0 ? clean.slice(idx + 1) : clean);
    return base.replace(/\.epub$/i, '').trim() || base;
  }

  private extractH5aiItems(payload: unknown): H5aiItem[] | null {
    const visit = (
      node: unknown,
      depth: number,
      isListing: boolean,
    ): H5aiItem[] | null => {
      if (!node || typeof node !== 'object' || depth > 5) return null;
      if (Array.isArray(node)) {
        const items = node.filter(
          item =>
            item &&
            typeof item === 'object' &&
            typeof (item as H5aiItem).href === 'string',
        ) as H5aiItem[];
        return items.length > 0 || (isListing && node.length === 0)
          ? items
          : null;
      }
      const record = node as Record<string, unknown>;
      if (record.error) return null;
      const direct = visit(record.items, depth + 1, true);
      if (direct) return direct;
      for (const key in record) {
        if (
          !Object.prototype.hasOwnProperty.call(record, key) ||
          /^(items|options|types|theme|langs)$/.test(key)
        ) {
          continue;
        }
        const nested = visit(record[key], depth + 1, false);
        if (nested) return nested;
      }
      return null;
    };
    return visit(payload, 0, true);
  }

  private toImmediateEntries(
    items: H5aiItem[],
    parentDirHref: string,
  ): DirEntry[] {
    const result: DirEntry[] = [];
    const seen: Record<string, boolean> = {};
    for (const item of items) {
      if (!item.href) continue;
      const href = this.encodeHref(item.href, parentDirHref);
      if (!this.isSafeChildHref(href, parentDirHref)) continue;
      const decodedKey = safeDecode(href);
      if (seen[decodedKey]) continue;
      seen[decodedKey] = true;
      const isFolder = /\/$/.test(href);
      const sizeNum = Number(item.size);
      result.push({
        href,
        name: this.entryNameFromHref(href),
        isFolder,
        size: isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined,
      });
    }
    return result.sort((a, b) => naturalCompare(a.name, b.name));
  }

  private parseHtmlDirectory(html: string, parentDirHref: string): DirEntry[] {
    const $ = loadCheerio(html);
    const items: H5aiItem[] = [];
    const containers = $(
      '#items a[href], #items [data-href], .item a[href], .item[data-href], #fallback a[href], table a[href], a[href], [data-href]',
    );
    containers.each((_, el) => {
      const node = $(el);
      const rawHref = node.attr('data-href') || node.attr('href');
      if (!rawHref) return;
      const trimmed = rawHref.trim();
      // Skip fragment links, parent sort queries (?C=N;O=D), and external hosts.
      if (
        !trimmed ||
        trimmed.charAt(0) === '#' ||
        trimmed.charAt(0) === '?' ||
        /^(?:javascript|mailto):/i.test(trimmed)
      ) {
        return;
      }
      if (
        /^[a-z][a-z0-9+.-]*:/i.test(trimmed) &&
        !isAllowedOriginUrl(trimmed)
      ) {
        return;
      }
      items.push({ href: trimmed, size: node.attr('data-size') });
    });
    return this.toImmediateEntries(items, parentDirHref);
  }

  private async tryJsonDirectory(
    origin: string,
    dirHref: string,
    referer: string,
  ): Promise<{
    entries: DirEntry[] | null;
    challenge: boolean;
    rateLimited: boolean;
  }> {
    try {
      const apiRes = await fetchApi(origin, {
        method: 'POST',
        headers: {
          Accept: 'application/json,text/plain,*/*',
          'Content-Type': 'application/json;charset=utf-8',
          Origin: origin.replace(/\/$/, ''),
          Referer: referer,
        },
        body: JSON.stringify({
          action: 'get',
          items: { href: dirHref, what: 1 },
        }),
      });
      const cfMitigated = getHeader(apiRes.headers, 'cf-mitigated');
      const body = await apiRes.text();
      if (apiRes.status === 429) {
        return { entries: null, challenge: false, rateLimited: true };
      }
      if (isCloudflareChallenge(apiRes.status, cfMitigated, body)) {
        return { entries: null, challenge: true, rateLimited: false };
      }
      if (apiRes.ok) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
        const items = parsed ? this.extractH5aiItems(parsed) : null;
        if (items !== null) {
          return {
            entries: this.toImmediateEntries(items, dirHref),
            challenge: false,
            rateLimited: false,
          };
        }
      }
    } catch {
      // Network/CORS error on POST falls back to GET HTML.
    }
    return { entries: null, challenge: false, rateLimited: false };
  }

  private async loadDirectory(
    rawDirHref: string,
    origin: string = this.site,
  ): Promise<DirEntry[]> {
    const baseOrigin = this.normalizeOrigin(origin);
    const dirHref = this.encodeHref(
      /\/$/.test(rawDirHref) ? rawDirHref : `${rawDirHref}/`,
    );
    const cacheKey = `${baseOrigin}${dirHref}`;
    const cached = this.dirCache[cacheKey];
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.items;
    }

    const pageUrl = `${baseOrigin}${dirHref.replace(/^\/+/, '')}`;
    const preferHtml = baseOrigin === MIRROR_ORIGIN;
    let jsonChallenge = false;

    // On server.elscione.com, try the fast h5ai JSON API first.
    // On server.elsci.one (mirror), POST / is frequently blocked by Cloudflare
    // WAF even when GET HTML works, so try GET HTML first.
    if (!preferHtml) {
      const jsonResult = await this.tryJsonDirectory(
        baseOrigin,
        dirHref,
        pageUrl,
      );
      if (jsonResult.rateLimited) {
        throw new Error(
          'Too many requests (HTTP 429). Please try again later.',
        );
      }
      if (jsonResult.entries !== null) {
        this.dirCache[cacheKey] = { at: Date.now(), items: jsonResult.entries };
        return jsonResult.entries;
      }
      jsonChallenge = jsonResult.challenge;
    }

    const pageRes = await fetchApi(pageUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        Referer: baseOrigin,
      },
    });
    const cfMitigated = getHeader(pageRes.headers, 'cf-mitigated');
    const html = await pageRes.text();

    if (pageRes.status === 429) {
      throw new Error('Too many requests (HTTP 429). Please try again later.');
    }
    if (isCloudflareChallenge(pageRes.status, cfMitigated, html)) {
      const host = baseOrigin.replace(/^https?:\/\/|\/$/g, '');
      throw new Error(
        `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry (or switch Server in filters).`,
      );
    }
    if (pageRes.status === 403) {
      throw new Error(
        'Access refused by Elscione (HTTP 403). Open in WebView or try switching Server in filters.',
      );
    }
    if (pageRes.status === 404) {
      throw new Error('Directory not found on Elscione (HTTP 404).');
    }
    if (!pageRes.ok) {
      throw new Error(
        `Failed to fetch Elscione directory (HTTP ${pageRes.status}).`,
      );
    }

    const entries = this.parseHtmlDirectory(html, dirHref);
    if (entries.length > 0) {
      this.dirCache[cacheKey] = { at: Date.now(), items: entries };
      return entries;
    }

    // If GET returned an empty h5ai shell (JS-rendered directory), try POST JSON API.
    if (preferHtml) {
      const jsonResult = await this.tryJsonDirectory(
        baseOrigin,
        dirHref,
        pageUrl,
      );
      if (jsonResult.rateLimited) {
        throw new Error(
          'Too many requests (HTTP 429). Please try again later.',
        );
      }
      if (jsonResult.entries !== null) {
        this.dirCache[cacheKey] = { at: Date.now(), items: jsonResult.entries };
        return jsonResult.entries;
      }
      if (jsonResult.challenge) {
        const host = baseOrigin.replace(/^https?:\/\/|\/$/g, '');
        throw new Error(
          `Elscione (${host}) returned an empty HTML shell and blocked the JSON API via Cloudflare. Open ${host} in WebView or switch Server in filters.`,
        );
      }
    } else if (jsonChallenge) {
      const host = baseOrigin.replace(/^https?:\/\/|\/$/g, '');
      throw new Error(
        `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry (or switch Server in filters).`,
      );
    }

    this.dirCache[cacheKey] = { at: Date.now(), items: entries };
    return entries;
  }

  private entryToNovelItem(entry: DirEntry): Plugin.NovelItem {
    return {
      name: entry.name,
      path: entry.href.replace(/^\/+/, ''),
    };
  }

  private isReadableNovelEntry(entry: DirEntry): boolean {
    return entry.isFolder || /\.epub$/i.test(entry.href);
  }

  async popularNovels(
    pageNo: number,
    { filters }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;
    const collection = filters?.collection?.value || COLLECTIONS[0].value;
    const origin = this.normalizeOrigin(filters?.server?.value);
    this.activeOrigin = origin;
    const entries = await this.loadDirectory(collection, origin);
    return entries
      .filter(entry => this.isReadableNovelEntry(entry))
      .slice(offset, offset + PAGE_SIZE)
      .map(entry => this.entryToNovelItem(entry));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = String(searchTerm || '').trim();
    if (!term) return [];

    const lower = term.toLowerCase();
    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;

    const scored: { entry: DirEntry; score: number }[] = [];
    const seen: Record<string, boolean> = {};
    let lastError: unknown = null;
    let succeeded = 0;

    for (const col of COLLECTIONS) {
      try {
        const entries = await this.loadDirectory(col.value, this.activeOrigin);
        succeeded += 1;
        for (const entry of entries) {
          if (!this.isReadableNovelEntry(entry)) continue;
          const key = safeDecode(entry.href);
          if (seen[key]) continue;
          const lowerName = entry.name.toLowerCase();
          let score = 0;
          if (lowerName === lower) score = 3;
          else if (lowerName.indexOf(lower) === 0) score = 2;
          else if (lowerName.indexOf(lower) !== -1) score = 1;
          if (score > 0) {
            seen[key] = true;
            scored.push({ entry, score });
          }
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (succeeded === 0 && lastError) {
      throw lastError;
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return naturalCompare(a.entry.name, b.entry.name);
    });

    return scored
      .slice(offset, offset + PAGE_SIZE)
      .map(item => this.entryToNovelItem(item.entry));
  }

  private async collectEpubsRecursive(
    dirHref: string,
    depth: number,
    out: DirEntry[],
    nonEpubCount: { value: number },
    origin: string,
  ): Promise<void> {
    const entries = await this.loadDirectory(dirHref, origin);
    for (const entry of entries) {
      if (!entry.isFolder) {
        if (/\.epub$/i.test(entry.href)) {
          out.push(entry);
        } else if (/\.(pdf|cbz|cbr)$/i.test(entry.href)) {
          nonEpubCount.value += 1;
        }
      } else if (depth < MAX_FOLDER_DEPTH) {
        await this.collectEpubsRecursive(
          entry.href,
          depth + 1,
          out,
          nonEpubCount,
          origin,
        );
      }
    }
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const isFile = /\.epub$/i.test(novelPath.split(/[?#]/)[0]);
    const encodedHref = this.encodeHref(isFile ? novelPath : `${novelPath}/`);
    if (!encodedHref) {
      throw new Error(`Invalid Elscione path: ${novelPath}`);
    }
    const relativePath = encodedHref.replace(/^\/+/, '');
    const title = this.entryNameFromHref(encodedHref);

    const decodedParts = safeDecode(relativePath)
      .split('/')
      .filter(p => p.length > 0);
    const collectionLabel = decodedParts.length > 1 ? decodedParts[0] : '';

    const novel: Plugin.SourceNovel = {
      path: relativePath,
      name: title,
      status: NovelStatus.Unknown,
    };

    if (collectionLabel) {
      novel.info = [{ label: 'Collection', value: collectionLabel }];
    }

    if (isFile) {
      novel.chapters = [
        {
          name: title,
          path: relativePath,
          chapterNumber: 1,
        },
      ];
      return novel;
    }

    const epubs: DirEntry[] = [];
    const nonEpubCount = { value: 0 };
    await this.collectEpubsRecursive(
      encodedHref,
      0,
      epubs,
      nonEpubCount,
      this.activeOrigin,
    );

    if (epubs.length === 0 && nonEpubCount.value > 0) {
      throw new Error(
        'This Elscione folder contains only PDF/CBZ/CBR files. Only EPUB volumes can be read in LNReader.',
      );
    }

    epubs.sort((a, b) => naturalCompare(a.name, b.name));
    novel.chapters = epubs.map((entry, idx) => ({
      name: entry.name,
      path: entry.href.replace(/^\/+/, ''),
      chapterNumber: idx + 1,
    }));

    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const relativePath = this.normalizeRelativePath(chapterPath);
    if (!relativePath || !/\.epub$/i.test(relativePath)) {
      throw new Error('Only EPUB files are supported on Elscione.');
    }

    const origin = this.activeOrigin;
    const host = origin.replace(/^https?:\/\/|\/$/g, '');
    const url = `${origin}${relativePath}`;
    const response = await fetchApi(url, {
      headers: {
        Accept: 'application/epub+zip,application/octet-stream,*/*',
        Referer: origin,
      },
    });
    const cfMitigated = getHeader(response.headers, 'cf-mitigated');
    const contentType = (
      getHeader(response.headers, 'content-type') || ''
    ).toLowerCase();

    if (cfMitigated && /challenge/i.test(cfMitigated)) {
      throw new Error(
        `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry.`,
      );
    }
    if (response.status === 403 || response.status === 503) {
      throw new Error(
        `Access blocked by Elscione (${host}, HTTP ${response.status}). Please open ${host} in WebView and retry.`,
      );
    }
    if (response.status === 404) {
      throw new Error('EPUB file not found on Elscione (HTTP 404).');
    }
    if (!response.ok) {
      throw new Error(`Failed to download EPUB (HTTP ${response.status}).`);
    }
    if (contentType.indexOf('text/html') !== -1) {
      const text = await response.text();
      if (isCloudflareChallenge(response.status, cfMitigated, text)) {
        throw new Error(
          `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry.`,
        );
      }
      throw new Error(
        `Elscione (${host}) returned an HTML page instead of an EPUB file. Please open ${host} in WebView and retry.`,
      );
    }

    const buffer = await response.arrayBuffer();
    const zip = new ZipArchive(new Uint8Array(buffer));
    const container = zip.readText('META-INF/container.xml') || '';
    const opfPath = loadCheerio(container, { xmlMode: true })('rootfile').attr(
      'full-path',
    );
    const opf = opfPath ? zip.readText(opfPath) : undefined;
    if (!opfPath || !opf) {
      throw new Error('Invalid EPUB: missing container or OPF manifest.');
    }

    const $opf = loadCheerio(opf, { xmlMode: true });
    const manifest: Record<string, string> = {};
    $opf('manifest > item').each((_, el) => {
      const item = $opf(el);
      const props = item.attr('properties') || '';
      if (!/\bnav\b/.test(props)) {
        manifest[item.attr('id') || ''] = item.attr('href') || '';
      }
    });

    const sections: string[] = [];
    let chapterSize = 0;
    $opf('spine > itemref').each((_, el) => {
      const href = manifest[$opf(el).attr('idref') || ''];
      if (!href || $opf(el).attr('linear') === 'no') return;
      const xhtml = zip.readText(resolveZipPath(opfPath, href));
      if (!xhtml) return;
      const $ = loadCheerio(xhtml);
      $('script, style, img, svg, image').remove();
      if (!$('body').text().trim()) return;
      const html = ($('body').html() || '').trim();
      if (!html) return;
      chapterSize += html.length;
      if (chapterSize > MAX_CHAPTER_HTML) {
        throw new Error('EPUB text exceeded the reader size limit.');
      }
      sections.push(html);
    });

    if (sections.length === 0) {
      throw new Error('No readable content found inside EPUB.');
    }
    return sections.join('<hr />');
  }

  resolveUrl = (path: string): string => {
    return `${this.activeOrigin}${this.normalizeRelativePath(path)}`;
  };
}

export default new Elscione();
