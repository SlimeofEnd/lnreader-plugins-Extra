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
  nameLength: number;
  extraLength: number;
};

const MIRROR_ORIGIN = 'https://server.elsci.one/';
const ORIGINAL_ORIGIN = 'https://server.elscione.com/';

/** Per-entry, range-fetch, and whole-chapter caps for mobile/Hermes RAM safety. */
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_CHAPTER_HTML = 4 * 1024 * 1024;
const FULL_GET_THRESHOLD_BYTES = 2 * 1024 * 1024;
const RANGE_TAIL_BYTES = 65536;
const RANGE_COALESCE_GAP_BYTES = 65536;
const RANGE_MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const RANGE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const LOCAL_HEADER_SLACK_BYTES = 512;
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

function fillArray(length: number, value: number): number[] {
  const arr: number[] = [];
  for (let i = 0; i < length; i++) arr.push(value);
  return arr;
}

type Huffman = { counts: number[]; symbols: number[] };

const buildHuffman = (lengths: number[]): Huffman => {
  const counts = fillArray(16, 0);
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
const FIXED_DISTANCES = buildHuffman(fillArray(30, 5));

/** Raw DEFLATE (RFC 1951) decoder for Hermes/QuickJS (no DecompressionStream). */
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
      const codeLengths = fillArray(19, 0);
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
    } else if (b < 0xe0 && i + 1 < bytes.length) {
      codes.push(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if (b < 0xf0 && i + 2 < bytes.length) {
      codes.push(
        ((b & 0x0f) << 12) |
          ((bytes[i + 1] & 0x3f) << 6) |
          (bytes[i + 2] & 0x3f),
      );
      i += 3;
    } else if (i + 3 < bytes.length) {
      const surrogate =
        (((b & 0x07) << 18) |
          ((bytes[i + 1] & 0x3f) << 12) |
          ((bytes[i + 2] & 0x3f) << 6) |
          (bytes[i + 3] & 0x3f)) -
        0x10000;
      codes.push(0xd800 + (surrogate >> 10), 0xdc00 + (surrogate & 0x3ff));
      i += 4;
    } else {
      codes.push(0xfffd);
      i += 1;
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
 * Reads binary bytes from a Fetch Response across Node, Expo 58+ (expo/fetch),
 * older React Native (whatwg-fetch without response.arrayBuffer), and
 * LNReader-compatible third-party apps.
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
      'This reader app cannot read binary EPUB responses (missing arrayBuffer/FileReader support).',
    );
  }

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

  // Unwrap Kobo/generic span wrappers inner-to-outer to trim bloated DOM markup.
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

  return (body.html() || '').replace(/<!--[\s\S]*?-->/g, '').trim();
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

function originFromUrl(rawUrl: string): string | null {
  if (rawUrl.indexOf(ORIGINAL_ORIGIN) === 0) return ORIGINAL_ORIGIN;
  if (rawUrl.indexOf(MIRROR_ORIGIN) === 0) return MIRROR_ORIGIN;
  return null;
}

function alternateOrigin(origin: string): string {
  return origin === MIRROR_ORIGIN ? ORIGINAL_ORIGIN : MIRROR_ORIGIN;
}

function readFilterValue(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry;
  if (
    entry &&
    typeof entry === 'object' &&
    typeof (entry as { value?: unknown }).value === 'string'
  ) {
    return (entry as { value: string }).value;
  }
  return undefined;
}

function safeReadText(response: {
  text?: () => Promise<string>;
}): Promise<string> {
  if (!response || typeof response.text !== 'function') {
    return Promise.resolve('');
  }
  return response.text().catch(() => '');
}

function fallbackNaturalCompare(a: string, b: string): number {
  const pa = a.toLowerCase().match(/\d+|\D+/g) || [a.toLowerCase()];
  const pb = b.toLowerCase().match(/\d+|\D+/g) || [b.toLowerCase()];
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    if (pa[i] === pb[i]) continue;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      const diff = parseInt(pa[i], 10) - parseInt(pb[i], 10);
      if (diff !== 0) return diff;
    }
    return pa[i] < pb[i] ? -1 : 1;
  }
  return pa.length - pb.length;
}

function naturalCompare(a: string, b: string): number {
  try {
    return a.localeCompare(b, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  } catch {
    return fallbackNaturalCompare(a, b);
  }
}

class Elscione implements Plugin.PluginBase {
  id = 'elscione';
  name = 'Elscione';
  icon = 'src/multi/elscione/icon.png';
  site = MIRROR_ORIGIN;
  version = '1.2.0';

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
          Referer: referer,
        },
        body: JSON.stringify({
          action: 'get',
          items: { href: dirHref, what: 1 },
        }),
      });
      const cfMitigated = getHeader(apiRes.headers, 'cf-mitigated');
      const body = await safeReadText(apiRes);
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

  private async loadDirectoryFromOrigin(
    rawDirHref: string,
    baseOrigin: string,
  ): Promise<DirEntry[]> {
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
    const html = await safeReadText(pageRes);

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

  private async loadDirectory(
    rawDirHref: string,
    origin: string = this.site,
  ): Promise<DirEntry[]> {
    const primary = this.normalizeOrigin(origin);
    try {
      const entries = await this.loadDirectoryFromOrigin(rawDirHref, primary);
      this.activeOrigin = primary;
      return entries;
    } catch (primaryErr) {
      const msg =
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      if (/HTTP 429/.test(msg)) {
        throw primaryErr;
      }
      const fallback = alternateOrigin(primary);
      try {
        const entries = await this.loadDirectoryFromOrigin(
          rawDirHref,
          fallback,
        );
        this.activeOrigin = fallback;
        return entries;
      } catch {
        throw primaryErr;
      }
    }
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
    options?: Partial<Plugin.PopularNovelsOptions<Filters>>,
  ): Promise<Plugin.NovelItem[]> {
    const page = Number(pageNo) > 0 ? Number(pageNo) : 1;
    const offset = (page - 1) * PAGE_SIZE;
    const filters = options && options.filters;
    const collection =
      readFilterValue(filters?.collection) || COLLECTIONS[0].value;
    const origin = this.normalizeOrigin(readFilterValue(filters?.server));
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
    const rawPath = String(novelPath || '').trim();
    const explicitOrigin = originFromUrl(rawPath);
    const origin = explicitOrigin || this.activeOrigin;
    const isFile = /\.epub$/i.test(rawPath.split(/[?#]/)[0]);
    const encodedHref = this.encodeHref(isFile ? rawPath : `${rawPath}/`);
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
      origin,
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

  private async requestEpub(
    epubUrl: string,
    refererUrl: string,
    host: string,
    rangeHeader?: string,
  ): Promise<
    | { status: number; headers: unknown; bytes: Uint8Array }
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
    const cfMitigated = getHeader(response.headers, 'cf-mitigated');
    const contentType = (
      getHeader(response.headers, 'content-type') || ''
    ).toLowerCase();

    if (cfMitigated && /challenge/i.test(cfMitigated)) {
      return {
        status: response.status || 403,
        error: new Error(
          `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry.`,
        ),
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
    if (response.status === 403 || response.status === 503) {
      return {
        status: response.status,
        error: new Error(
          `Access blocked by Elscione (${host}, HTTP ${response.status}). Please open ${host} in WebView and retry.`,
        ),
      };
    }
    if (response.status === 404) {
      return {
        status: 404,
        error: new Error('EPUB file not found on Elscione (HTTP 404).'),
      };
    }
    if (!response.ok) {
      return {
        status: response.status,
        error: new Error(`Failed to download EPUB (HTTP ${response.status}).`),
      };
    }
    if (contentType.indexOf('text/html') !== -1) {
      const text = await safeReadText(response);
      if (isCloudflareChallenge(response.status, cfMitigated, text)) {
        return {
          status: 403,
          error: new Error(
            `Cloudflare is blocking requests to ${host}. Please open ${host} in WebView, complete verification, and retry.`,
          ),
        };
      }
      return {
        status: response.status,
        error: new Error(
          `Elscione (${host}) returned an HTML page instead of an EPUB file. Please open ${host} in WebView and retry.`,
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
        'This EPUB contains no readable text (it may be an image-only art book or fixed-layout comic).',
      );
    }
    return sections.join('<hr />');
  }

  private async readEpubFromOrigin(
    relativePath: string,
    origin: string,
  ): Promise<string> {
    const host = origin.replace(/^https?:\/\/|\/$/g, '');
    const epubUrl = `${origin}${relativePath}`;

    const tailRes = await this.requestEpub(
      epubUrl,
      origin,
      host,
      `bytes=-${RANGE_TAIL_BYTES}`,
    );
    if ('error' in tailRes) throw tailRes.error;

    if (tailRes.status === 200) {
      const zip = new ZipArchive(tailRes.bytes);
      return this.extractEpubHtmlFromArchive(async name => zip.readText(name));
    }

    const tailRange = parseContentRange(
      getHeader(tailRes.headers, 'content-range'),
    );
    if (
      tailRes.status !== 206 ||
      !tailRange ||
      tailRange.total <= FULL_GET_THRESHOLD_BYTES
    ) {
      if (
        tailRange &&
        tailRange.start === 0 &&
        tailRange.end === tailRange.total - 1
      ) {
        const zip = new ZipArchive(tailRes.bytes);
        return this.extractEpubHtmlFromArchive(async name =>
          zip.readText(name),
        );
      }
      const fullRes = await this.requestEpub(epubUrl, origin, host);
      if ('error' in fullRes) throw fullRes.error;
      const zip = new ZipArchive(fullRes.bytes);
      return this.extractEpubHtmlFromArchive(async name => zip.readText(name));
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
        origin,
        host,
        `bytes=${eocd.cdOffset}-${cdEnd}`,
      );
      if ('error' in cdRes) throw cdRes.error;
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
        origin,
        host,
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
        'This EPUB contains no readable text (it may be an image-only art book or fixed-layout comic).',
      );
    }
    return sections.join('<hr />');
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const rawPath = String(chapterPath || '').trim();
    const explicitOrigin = originFromUrl(rawPath);
    const primary = explicitOrigin || this.activeOrigin;
    const relativePath = this.normalizeRelativePath(rawPath);
    if (!relativePath || !/\.epub$/i.test(relativePath)) {
      throw new Error('Only EPUB files are supported on Elscione.');
    }

    try {
      const html = await this.readEpubFromOrigin(relativePath, primary);
      this.activeOrigin = primary;
      return html;
    } catch (primaryErr) {
      const msg =
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      if (
        /no readable text|exceeded the|Invalid EPUB|HTTP 429|Unsupported EPUB/i.test(
          msg,
        )
      ) {
        throw primaryErr;
      }
      const fallback = alternateOrigin(primary);
      try {
        const html = await this.readEpubFromOrigin(relativePath, fallback);
        this.activeOrigin = fallback;
        return html;
      } catch {
        throw primaryErr;
      }
    }
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    const raw = String(path || '').trim();
    if (!raw) return this.activeOrigin;
    const explicitOrigin = originFromUrl(raw);
    const origin = explicitOrigin || this.activeOrigin;
    return `${origin}${this.normalizeRelativePath(raw)}`;
  };
}

export default new Elscione();
