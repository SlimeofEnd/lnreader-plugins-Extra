import { load as loadCheerio } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { FilterTypes, Filters } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';

type ContentKind = 'webnovel' | 'ln' | 'comic';
type NovelFilterType = 'all' | 'webnovel' | 'ln';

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
  kind: 'webnovel' | 'ln';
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
    added_at?: string;
  }[];
};

type ChapterData = {
  series?: string;
  rows?: [string, string, string?][];
};

type ZipEntry = {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
  nameLength: number;
  extraLength: number;
};

const PAGE_SIZE = 24;
const LATEST_WN_PAGE_SIZE = 18;
const LATEST_LN_PAGE_SIZE = 6;
const CACHE_TTL_MS = 10 * 60 * 1000;

/** Per-entry, range-fetch, and whole-volume caps for Hermes RAM safety. */
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_CHAPTER_HTML = 4 * 1024 * 1024;
const FULL_GET_THRESHOLD_BYTES = 2 * 1024 * 1024;
const RANGE_TAIL_BYTES = 65536;
const RANGE_COALESCE_GAP_BYTES = 65536;
const RANGE_MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const RANGE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const LOCAL_HEADER_SLACK_BYTES = 512;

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

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(raw: string): Uint8Array {
  const commaIdx = raw.indexOf(',');
  const cleaned = (commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw).replace(
    /[^A-Za-z0-9+/=]/g,
    '',
  );
  const len = cleaned.length;
  if (len === 0) return new Uint8Array(0);
  const pad =
    cleaned.charAt(len - 1) === '='
      ? cleaned.charAt(len - 2) === '='
        ? 2
        : 1
      : 0;
  const out = new Uint8Array(Math.floor((len * 3) / 4) - pad);
  let outPos = 0;
  for (let i = 0; i < len; i += 4) {
    const a = BASE64_CHARS.indexOf(cleaned.charAt(i));
    const b = BASE64_CHARS.indexOf(cleaned.charAt(i + 1));
    const cChar = cleaned.charAt(i + 2);
    const dChar = cleaned.charAt(i + 3);
    const c = cChar === '=' ? 0 : BASE64_CHARS.indexOf(cChar);
    const d = dChar === '=' ? 0 : BASE64_CHARS.indexOf(dChar);
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outPos < out.length) out[outPos++] = (triple >>> 16) & 0xff;
    if (cChar !== '=' && outPos < out.length) {
      out[outPos++] = (triple >>> 8) & 0xff;
    }
    if (dChar !== '=' && outPos < out.length) out[outPos++] = triple & 0xff;
  }
  return out.subarray(0, outPos);
}

/**
 * Reads binary bytes from a Fetch Response across Node 22, Expo 58+ (expo/fetch),
 * and older React Native / Expo 54 (whatwg-fetch without response.arrayBuffer).
 */
async function readResponseBytes(response: {
  headers?: unknown;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  blob?: () => Promise<unknown>;
}): Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  if (typeof response.arrayBuffer === 'function') {
    try {
      const buf = await response.arrayBuffer();
      if (buf && typeof buf.byteLength === 'number') {
        bytes = new Uint8Array(buf);
      }
    } catch {
      bytes = null;
    }
  }
  if (!bytes && typeof response.blob === 'function') {
    const blob = await response.blob();
    if (typeof FileReader !== 'undefined') {
      bytes = await new Promise<Uint8Array>((resolve, reject) => {
        const fr = new FileReader();
        fr.onloadend = () => {
          const result = fr.result;
          if (result instanceof ArrayBuffer) {
            resolve(new Uint8Array(result));
          } else if (typeof result === 'string') {
            resolve(base64ToBytes(result));
          } else {
            reject(new Error('Unsupported FileReader result type.'));
          }
        };
        fr.onerror = () => reject(new Error('Failed to read EPUB blob data.'));
        fr.onabort = () => reject(new Error('Reading EPUB blob was aborted.'));
        if (typeof fr.readAsDataURL === 'function') {
          fr.readAsDataURL(blob as Blob);
        } else {
          reject(new Error('FileReader.readAsDataURL is unavailable.'));
        }
      });
    }
  }
  if (!bytes) {
    throw new Error(
      'This LNReader version cannot read binary EPUB responses (missing arrayBuffer/FileReader support).',
    );
  }

  // Catch silent mid-body truncation (e.g. Expo Android expo/fetch issue #50213).
  const encoding = (
    getHeader(response.headers, 'content-encoding') || ''
  ).toLowerCase();
  const contentLengthRaw = getHeader(response.headers, 'content-length');
  if (
    (!encoding || encoding === 'identity') &&
    contentLengthRaw &&
    /^\d+$/.test(contentLengthRaw.trim())
  ) {
    const expected = parseInt(contentLengthRaw.trim(), 10);
    if (expected > 0 && bytes.length < expected) {
      throw new Error(
        `Incomplete EPUB download (${bytes.length} of ${expected} bytes received). Please retry.`,
      );
    }
  }
  return bytes;
}

type ContentRangeInfo = { start: number; end: number; total: number };

function parseContentRange(header: string | null): ContentRangeInfo | null {
  if (!header) return null;
  const match = header.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
  if (!match) return null;
  const start = parseInt(match[1], 10);
  const end = parseInt(match[2], 10);
  const total = parseInt(match[3], 10);
  if (!isFinite(start) || !isFinite(end) || !isFinite(total)) return null;
  if (total <= 0 || end < start || end >= total) return null;
  return { start, end, total };
}

type EocdInfo = { count: number; cdSize: number; cdOffset: number };

function findEocd(bytes: Uint8Array): EocdInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let eocd = bytes.length - 22;
  while (eocd >= 0) {
    if (view.getUint32(eocd, true) === 0x06054b50) {
      return {
        count: view.getUint16(eocd + 10, true),
        cdSize: view.getUint32(eocd + 12, true),
        cdOffset: view.getUint32(eocd + 16, true),
      };
    }
    eocd--;
  }
  throw new Error('Downloaded file is not a valid EPUB/ZIP.');
}

function parseCentralDirectory(
  cdBytes: Uint8Array,
  count: number,
): Record<string, ZipEntry> {
  const entries: Record<string, ZipEntry> = {};
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.length);
  let pos = 0;
  for (let i = 0; i < count && pos + 46 <= cdBytes.length; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    if (pos + 46 + nameLength > cdBytes.length) break;
    const name = decodeUtf8(cdBytes.subarray(pos + 46, pos + 46 + nameLength));
    entries[name] = {
      method: view.getUint16(pos + 10, true),
      compressedSize: view.getUint32(pos + 20, true),
      uncompressedSize: view.getUint32(pos + 24, true),
      offset: view.getUint32(pos + 42, true),
      nameLength,
      extraLength,
    };
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function lookupZipEntry(
  entries: Record<string, ZipEntry>,
  name: string,
): ZipEntry | undefined {
  return (
    entries[name] ||
    entries[name.replace(/^\.\//, '')] ||
    entries[safeDecode(name)]
  );
}

function extractEntryFromSlice(
  slice: Uint8Array,
  sliceStart: number,
  entry: ZipEntry,
): string | null {
  const localPos = entry.offset - sliceStart;
  if (localPos < 0 || localPos + 30 > slice.length) return null;
  const view = new DataView(slice.buffer, slice.byteOffset, slice.length);
  if (view.getUint32(localPos, true) !== 0x04034b50) {
    throw new Error('Invalid EPUB local file header.');
  }
  const nameLength = view.getUint16(localPos + 26, true);
  const extraLength = view.getUint16(localPos + 28, true);
  const dataStart = localPos + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > slice.length) return null;
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Unsupported EPUB compression method (${entry.method}).`);
  }
  const data = slice.subarray(dataStart, dataEnd);
  if (
    (entry.method === 0 ? data.length : entry.uncompressedSize) >
    MAX_DECOMPRESSED_BYTES
  ) {
    throw new Error('EPUB entry exceeded the size limit.');
  }
  const raw = entry.method === 0 ? data : inflate(data, entry.uncompressedSize);
  return decodeUtf8(raw);
}

function cleanEpubSectionHtml(xhtml: string): string {
  // Expand self-closing raw-text XHTML tags (e.g. Kobo's `<script src="../js/kobo.js"/>`)
  // so HTML5 parsing does not swallow the rest of the document across any Cheerio version,
  // while preserving raw UTF-8 output.
  const normalizedXhtml = xhtml.replace(
    /<(script|style|title|iframe|textarea)\b((?:"[^"]*"|'[^']*'|[^>"'])*)\/>/gi,
    '<$1$2></$1>',
  );
  const $ = loadCheerio(normalizedXhtml);
  $(
    'script, style, img, svg, image, noscript, iframe, object, embed, link, meta',
  ).remove();

  const body = $('body');
  if (!body.length || !body.text().trim()) return '';

  // Unwrap Kobo/generic span wrappers inner-to-outer to remove huge DOM weight without losing formatting.
  const spans = body.find('span').toArray();
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = $(spans[i]);
    const cls = span.attr('class') || '';
    const style = span.attr('style') || '';
    if (
      !style &&
      (!cls || /\bkoboSpan\b/i.test(cls)) &&
      !/italic|bold|emph|strong|small-caps|sup|sub/i.test(cls)
    ) {
      span.replaceWith(span.html() || '');
    }
  }

  // Strip verbose publishing attributes to cut HTML size ~60% for faster Android WebView/sanitize-html.
  const attrsToDrop = [
    'class',
    'id',
    'style',
    'epub:type',
    'role',
    'lang',
    'xml:lang',
    'xmlns',
    'dir',
    'align',
  ];
  body.find('*').each((_, el) => {
    const node = $(el);
    const attribs = (el as { attribs?: Record<string, string> }).attribs;
    if (!attribs) return;
    for (const key in attribs) {
      if (!Object.prototype.hasOwnProperty.call(attribs, key)) continue;
      if (
        attrsToDrop.indexOf(key) !== -1 ||
        key.indexOf('data-') === 0 ||
        key.indexOf('xmlns:') === 0
      ) {
        node.removeAttr(key);
      }
    }
  });

  const html = (body.html() || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  return html;
}

/** Minimal read-only ZIP reader (central directory, stored/deflate). */
class ZipArchive {
  private entries: Record<string, ZipEntry>;

  constructor(private bytes: Uint8Array) {
    const eocd = findEocd(bytes);
    const cdSlice = bytes.subarray(
      Math.max(0, Math.min(eocd.cdOffset, bytes.length)),
    );
    this.entries = parseCentralDirectory(cdSlice, eocd.count);
  }

  readText(name: string): string | undefined {
    const entry = lookupZipEntry(this.entries, name);
    if (!entry) return undefined;
    const text = extractEntryFromSlice(this.bytes, 0, entry);
    if (text === null) {
      throw new Error('EPUB archive is truncated or corrupted.');
    }
    return text;
  }
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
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

function classifyKind(kind?: string): ContentKind {
  if (kind === 'webnovel') return 'webnovel';
  if (kind === 'comic' || kind === 'manga' || kind === 'manhwa') return 'comic';
  return 'ln';
}

function normalizeTypeFilter(raw?: string): NovelFilterType {
  if (raw === 'webnovel' || raw === 'ln') return raw;
  return 'all';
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
  version = '1.2.0';

  private bookshelfCache: BookshelfItem[] | null = null;
  private bookshelfCacheTime = 0;
  private bookshelfPromise: Promise<BookshelfItem[]> | null = null;
  private bookshelfIndex: IndexedItem[] | null = null;

  private titlesIndex: IndexedItem[] | null = null;
  private titlesCacheTime = 0;
  private titlesPromise: Promise<IndexedItem[]> | null = null;

  filters = {
    contentType: {
      type: FilterTypes.Picker,
      label: 'Type',
      value: 'all',
      options: [
        { label: 'All Novels (Web + Light Novels)', value: 'all' },
        { label: 'Web Novels (.txt)', value: 'webnovel' },
        { label: 'Light Novels (.epub)', value: 'ln' },
      ],
    },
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
        { label: 'Most Chapters / Volumes', value: 'count' },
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

  private async getCatalog(): Promise<BookshelfItem[]> {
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
          classifyKind(item.kind) !== 'comic',
      );
      this.bookshelfCache = novels;
      this.bookshelfCacheTime = Date.now();
      this.bookshelfIndex = novels.map((item, idx) => ({
        name: item.name,
        lower: item.name.toLowerCase(),
        folded: foldTitle(item.name.replace(SUFFIX_RE, '')),
        kind: classifyKind(item.kind) === 'ln' ? 'ln' : 'webnovel',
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
          kind: /\(\s*light novel\s*\)\s*$/i.test(name) ? 'ln' : 'webnovel',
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

  private async fetchRecentNovels(
    type: 'webnovel' | 'ln',
    limit: number,
    offset: number,
  ): Promise<Plugin.NovelItem[]> {
    const url = `${this.site}api/account/catalog/recent?days=60&limit=${limit}&offset=${offset}&type=${type}`;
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
          (!item.content_type || classifyKind(item.content_type) === type),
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

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;
    const typeFilter = normalizeTypeFilter(filters?.contentType?.value);

    if (showLatestNovels) {
      if (typeFilter === 'webnovel' || typeFilter === 'ln') {
        return this.fetchRecentNovels(typeFilter, PAGE_SIZE, offset);
      }
      const [webNovels, lightNovels] = await Promise.all([
        this.fetchRecentNovels(
          'webnovel',
          LATEST_WN_PAGE_SIZE,
          (page - 1) * LATEST_WN_PAGE_SIZE,
        ),
        this.fetchRecentNovels(
          'ln',
          LATEST_LN_PAGE_SIZE,
          (page - 1) * LATEST_LN_PAGE_SIZE,
        ),
      ]);
      const merged: Plugin.NovelItem[] = [];
      const seen: Record<string, boolean> = {};
      const pushUnique = (item: Plugin.NovelItem) => {
        if (!seen[item.path]) {
          seen[item.path] = true;
          merged.push(item);
        }
      };
      let wi = 0;
      let li = 0;
      while (wi < webNovels.length || li < lightNovels.length) {
        if (li < lightNovels.length) pushUnique(lightNovels[li++]);
        for (let k = 0; k < 3 && wi < webNovels.length; k++) {
          pushUnique(webNovels[wi++]);
        }
      }
      return merged;
    }

    const catalog = await this.getCatalog();
    const filtered =
      typeFilter === 'all'
        ? catalog
        : catalog.filter(item => classifyKind(item.kind) === typeFilter);
    const sortKey = filters?.sort?.value || 'views';
    const sorted = this.sortItems(filtered, sortKey);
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
    const kindBadge = $('.sh-meta a.skind').first().text().trim();
    if (kindBadge) {
      info.push({ label: 'Type', value: kindBadge });
    }
    const chapterCount = $('.sh-count').first().text().trim();
    if (chapterCount) {
      info.push({ label: 'Entries', value: chapterCount });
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
    const seenPaths: Record<string, boolean> = {};
    let sawComic = false;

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
        for (const row of chData.rows) {
          const file = row && row[0];
          if (typeof file !== 'string' || !file) continue;
          if (/\.(cbz|cbr)$/i.test(file)) {
            sawComic = true;
            continue;
          }
          if (!/\.(txt|epub)$/i.test(file)) continue;
          const path = `read/${encodeURIComponent(seriesName)}/${encodeURIComponent(
            file,
          )}`;
          if (seenPaths[path]) continue;
          seenPaths[path] = true;
          const label = (row[1] || file.replace(/\.(txt|epub)$/i, '')).trim();
          const releaseTime = parseReleaseDate(row[2]);
          chapters.push({
            name: label,
            path,
            releaseTime,
            chapterNumber: chapters.length + 1,
          });
        }
      }
    }

    if (chapters.length === 0) {
      const volLinks = $('.vol-list a.vl[href*="/read/"]');
      const linkSource =
        volLinks.length > 0 ? volLinks : $('a[href*="/read/"]');
      linkSource.each((_, el) => {
        const href = $(el).attr('href') || '';
        if (/\.(cbz|cbr)(?:[?#]|$)/i.test(href)) {
          sawComic = true;
          return;
        }
        if (!/\.(txt|epub)(?:[?#]|$)/i.test(href)) return;
        const path = this.normalizePath(href);
        if (!path || seenPaths[path]) return;
        seenPaths[path] = true;
        const labelFromSpan = $(el).find('.vt').first().text().trim();
        const dataFile = ($(el).attr('data-file') || '').replace(
          /\.(txt|epub)$/i,
          '',
        );
        const fallbackLabel = safeDecode(
          path.split('/').pop() || `Entry ${chapters.length + 1}`,
        ).replace(/\.(txt|epub)$/i, '');
        const name =
          labelFromSpan ||
          $(el).text().trim() ||
          dataFile ||
          fallbackLabel ||
          `Entry ${chapters.length + 1}`;
        chapters.push({
          name,
          path,
          chapterNumber: chapters.length + 1,
        });
      });
    }

    if (chapters.length === 0 && (sawComic || $('.skind-comic').length > 0)) {
      throw new Error(
        'Cyrisia comics (.cbz/.cbr) are image archives and are not supported in LNReader; try the web novel or light novel version if available.',
      );
    }

    novel.chapters = chapters;
    return novel;
  }

  private async requestEpub(
    epubUrl: string,
    refererUrl: string,
    rangeHeader?: string,
  ): Promise<
    | {
        status: number;
        headers: unknown;
        bytes: Uint8Array;
      }
    | { status: number; error: Error }
  > {
    const headers: Record<string, string> = {
      Accept: 'application/epub+zip,application/octet-stream,*/*',
      'Accept-Encoding': 'identity',
      Referer: refererUrl,
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }

    const response = await fetchApi(epubUrl, { headers });
    const contentType = (
      getHeader(response.headers, 'content-type') || ''
    ).toLowerCase();

    if (response.status === 404) {
      return {
        status: 404,
        error: new Error('EPUB volume not found on Cyrisia (HTTP 404).'),
      };
    }
    if (response.status === 429) {
      return {
        status: 429,
        error: new Error(
          'Too many requests (HTTP 429). Please try again later.',
        ),
      };
    }
    if (response.status === 403) {
      let detail = '';
      try {
        const text = await response.text();
        if (contentType.indexOf('application/json') !== -1) {
          const parsed = JSON.parse(text) as { error?: unknown };
          if (parsed && typeof parsed.error === 'string') {
            detail = parsed.error;
          }
        }
      } catch {
        // Ignore body parse errors and report generic HTTP 403 message.
      }
      return {
        status: 403,
        error: new Error(
          detail
            ? `Cyrisia rejected the EPUB download (HTTP 403: ${detail}).`
            : 'Cyrisia blocked the EPUB download (HTTP 403). Please open this volume in WebView and retry.',
        ),
      };
    }
    if (!response.ok) {
      return {
        status: response.status,
        error: new Error(
          `Failed to download EPUB from Cyrisia (HTTP ${response.status}).`,
        ),
      };
    }
    if (contentType.indexOf('application/json') !== -1) {
      const text = await response.text();
      return {
        status: response.status,
        error: new Error(
          `Cyrisia returned JSON instead of an EPUB file: ${text.slice(0, 120)}`,
        ),
      };
    }
    if (contentType.indexOf('text/html') !== -1) {
      return {
        status: response.status,
        error: new Error(
          'Cyrisia returned an HTML page instead of an EPUB file. Please open this volume in WebView and retry.',
        ),
      };
    }

    const bytes = await readResponseBytes(response);
    return { status: response.status, headers: response.headers, bytes };
  }

  private async extractEpubHtmlFromArchive(
    readText: (name: string) => Promise<string | undefined>,
  ): Promise<string> {
    const container = (await readText('META-INF/container.xml')) || '';
    const opfPath = loadCheerio(container, { xmlMode: true })('rootfile').attr(
      'full-path',
    );
    const opf = opfPath ? await readText(opfPath) : undefined;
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

    const spinePaths: string[] = [];
    $opf('spine > itemref').each((_, el) => {
      const href = manifest[$opf(el).attr('idref') || ''];
      if (!href || $opf(el).attr('linear') === 'no') return;
      spinePaths.push(resolveZipPath(opfPath, href));
    });

    const sections: string[] = [];
    let chapterSize = 0;
    for (const path of spinePaths) {
      const xhtml = await readText(path);
      if (!xhtml) continue;
      const html = cleanEpubSectionHtml(xhtml);
      if (!html) continue;
      chapterSize += html.length;
      if (chapterSize > MAX_CHAPTER_HTML) {
        throw new Error('EPUB text exceeded the reader size limit.');
      }
      sections.push(html);
    }

    if (sections.length === 0) {
      throw new Error(
        'This EPUB volume contains no readable text (it may be an image-only art book or fixed-layout comic).',
      );
    }
    return sections.join('<hr />');
  }

  private async readEpubFromUrl(
    epubUrl: string,
    refererUrl: string,
  ): Promise<{ html: string } | { status: number; error: Error }> {
    // Request only the trailing 64 KB first so large image-heavy EPUBs (10–35 MB)
    // do not exhaust Hermes RAM or bandwidth on mobile.
    const tailRes = await this.requestEpub(
      epubUrl,
      refererUrl,
      `bytes=-${RANGE_TAIL_BYTES}`,
    );
    if ('error' in tailRes) {
      return tailRes;
    }

    // Server ignored Range and returned the full EPUB directly (HTTP 200).
    if (tailRes.status === 200) {
      const zip = new ZipArchive(tailRes.bytes);
      return {
        html: await this.extractEpubHtmlFromArchive(async name =>
          zip.readText(name),
        ),
      };
    }

    const tailRange = parseContentRange(
      getHeader(tailRes.headers, 'content-range'),
    );
    if (tailRes.status !== 206 || !tailRange) {
      // Unexpected partial response: fall back to a full GET.
      const fullRes = await this.requestEpub(epubUrl, refererUrl);
      if ('error' in fullRes) return fullRes;
      const zip = new ZipArchive(fullRes.bytes);
      return {
        html: await this.extractEpubHtmlFromArchive(async name =>
          zip.readText(name),
        ),
      };
    }

    // Already have the entire file inside the first response.
    if (tailRange.start === 0 && tailRange.end === tailRange.total - 1) {
      const zip = new ZipArchive(tailRes.bytes);
      return {
        html: await this.extractEpubHtmlFromArchive(async name =>
          zip.readText(name),
        ),
      };
    }

    // For small EPUBs (<= 2 MB), one full GET is faster than multiple range calls.
    if (tailRange.total <= FULL_GET_THRESHOLD_BYTES) {
      const fullRes = await this.requestEpub(epubUrl, refererUrl);
      if ('error' in fullRes) return fullRes;
      const zip = new ZipArchive(fullRes.bytes);
      return {
        html: await this.extractEpubHtmlFromArchive(async name =>
          zip.readText(name),
        ),
      };
    }

    const totalSize = tailRange.total;
    const eocd = findEocd(tailRes.bytes);
    let cdBytes: Uint8Array;
    if (
      eocd.cdOffset >= tailRange.start &&
      eocd.cdOffset + eocd.cdSize <= tailRange.end + 1
    ) {
      const relStart = eocd.cdOffset - tailRange.start;
      cdBytes = tailRes.bytes.subarray(relStart, relStart + eocd.cdSize);
    } else {
      const cdEnd = Math.min(totalSize - 1, eocd.cdOffset + eocd.cdSize - 1);
      const cdRes = await this.requestEpub(
        epubUrl,
        refererUrl,
        `bytes=${eocd.cdOffset}-${cdEnd}`,
      );
      if ('error' in cdRes) return cdRes;
      cdBytes = cdRes.bytes;
    }

    const entries = parseCentralDirectory(cdBytes, eocd.count);
    let totalFetched = tailRes.bytes.length + cdBytes.length;
    const chunks: { start: number; end: number; bytes: Uint8Array }[] = [];

    const fetchRangeChunk = async (start: number, end: number) => {
      const safeStart = Math.max(0, start);
      const safeEnd = Math.min(totalSize - 1, end);
      const size = safeEnd - safeStart + 1;
      if (size <= 0) return null;
      if (totalFetched + size > RANGE_MAX_TOTAL_BYTES) {
        throw new Error('EPUB text data exceeded the download size limit.');
      }
      const res = await this.requestEpub(
        epubUrl,
        refererUrl,
        `bytes=${safeStart}-${safeEnd}`,
      );
      if ('error' in res) throw res.error;
      const rangeInfo = parseContentRange(
        getHeader(res.headers, 'content-range'),
      );
      const actualStart = rangeInfo ? rangeInfo.start : safeStart;
      const chunk = {
        start: actualStart,
        end: actualStart + res.bytes.length - 1,
        bytes: res.bytes,
      };
      totalFetched += res.bytes.length;
      chunks.push(chunk);
      return chunk;
    };

    const estimateEntryEnd = (entry: ZipEntry): number =>
      Math.min(
        totalSize - 1,
        entry.offset +
          30 +
          entry.nameLength +
          entry.extraLength +
          entry.compressedSize +
          LOCAL_HEADER_SLACK_BYTES,
      );

    const findCachedEntry = (entry: ZipEntry): string | null => {
      for (const chunk of chunks) {
        if (entry.offset >= chunk.start && entry.offset <= chunk.end) {
          const text = extractEntryFromSlice(chunk.bytes, chunk.start, entry);
          if (text !== null) return text;
        }
      }
      return null;
    };

    const fetchEntry = async (entry: ZipEntry): Promise<string | undefined> => {
      const cached = findCachedEntry(entry);
      if (cached !== null) return cached;
      let end = estimateEntryEnd(entry);
      let chunk = await fetchRangeChunk(entry.offset, end);
      if (!chunk) return undefined;
      let text = extractEntryFromSlice(chunk.bytes, chunk.start, entry);
      if (text === null && end < totalSize - 1) {
        // Local file header extra field exceeded slack estimate; expand once.
        end = Math.min(totalSize - 1, end + 8192);
        chunk = await fetchRangeChunk(entry.offset, end);
        if (chunk) {
          text = extractEntryFromSlice(chunk.bytes, chunk.start, entry);
        }
      }
      return text === null ? undefined : text;
    };

    const readText = async (name: string): Promise<string | undefined> => {
      const entry = lookupZipEntry(entries, name);
      if (!entry) return undefined;
      return fetchEntry(entry);
    };

    // Prefetch metadata and then coalesce adjacent spine XHTML ranges into few HTTP 206 calls.
    const container = (await readText('META-INF/container.xml')) || '';
    const opfPath = loadCheerio(container, { xmlMode: true })('rootfile').attr(
      'full-path',
    );
    const opf = opfPath ? await readText(opfPath) : undefined;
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

    const spineEntries: ZipEntry[] = [];
    $opf('spine > itemref').each((_, el) => {
      const href = manifest[$opf(el).attr('idref') || ''];
      if (!href || $opf(el).attr('linear') === 'no') return;
      const entry = lookupZipEntry(entries, resolveZipPath(opfPath, href));
      if (entry) spineEntries.push(entry);
    });

    // Coalesce sorted spine entries into minimal range requests.
    const sorted = spineEntries.slice().sort((a, b) => a.offset - b.offset);
    const ranges: { start: number; end: number }[] = [];
    for (const entry of sorted) {
      const start = entry.offset;
      const end = estimateEntryEnd(entry);
      const last = ranges[ranges.length - 1];
      if (
        last &&
        start <= last.end + RANGE_COALESCE_GAP_BYTES &&
        Math.max(last.end, end) - last.start + 1 <= RANGE_MAX_CHUNK_BYTES
      ) {
        if (end > last.end) last.end = end;
      } else {
        ranges.push({ start, end });
      }
    }
    for (const range of ranges) {
      await fetchRangeChunk(range.start, range.end);
    }

    const sections: string[] = [];
    let chapterSize = 0;
    for (const entry of spineEntries) {
      const xhtml = await fetchEntry(entry);
      if (!xhtml) continue;
      const html = cleanEpubSectionHtml(xhtml);
      if (!html) continue;
      chapterSize += html.length;
      if (chapterSize > MAX_CHAPTER_HTML) {
        throw new Error('EPUB text exceeded the reader size limit.');
      }
      sections.push(html);
    }

    if (sections.length === 0) {
      throw new Error(
        'This EPUB volume contains no readable text (it may be an image-only art book or fixed-layout comic).',
      );
    }
    return { html: sections.join('<hr />') };
  }

  private async parseEpubChapter(normalizedPath: string): Promise<string> {
    const isBibiPath = normalizedPath.indexOf('bibi-bookshelf/') === 0;
    const readerPath = isBibiPath
      ? normalizedPath.replace(/^bibi-bookshelf\//, 'read/')
      : normalizedPath;
    const directEpubPath = isBibiPath
      ? normalizedPath
      : normalizedPath.replace(/^read\//, 'bibi-bookshelf/');

    const readerUrl = `${this.site}${readerPath}`;
    const directEpubUrl = `${this.site}${directEpubPath}`;

    let result = await this.readEpubFromUrl(directEpubUrl, readerUrl);
    if ('error' in result && result.status === 404 && !isBibiPath) {
      // Fallback to resolving <meta name="book-path"> from the /read/ wrapper page.
      const readerHtml = await this.fetchTextChecked(readerUrl);
      const $reader = loadCheerio(readerHtml);
      const bookPath = $reader('meta[name="book-path"]').attr('content');
      if (bookPath && bookPath.trim()) {
        result = await this.readEpubFromUrl(
          this.toAbsoluteUrl(bookPath),
          readerUrl,
        );
      }
    }
    if ('error' in result) {
      throw result.error;
    }
    return result.html;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const normalizedPath = this.normalizePath(chapterPath);
    if (!normalizedPath) {
      throw new Error(`Invalid Cyrisia chapter path: ${chapterPath}`);
    }
    if (/\.(cbz|cbr)$/i.test(normalizedPath)) {
      throw new Error(
        'Cyrisia comics (.cbz/.cbr) are image archives and are not supported in LNReader.',
      );
    }
    if (/\.epub$/i.test(normalizedPath)) {
      return this.parseEpubChapter(normalizedPath);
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
