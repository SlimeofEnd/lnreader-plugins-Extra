import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPluginInstance } from './live-check-plugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_PATH = path.join(REPO_ROOT, 'plugins/japanese/novelup.ts');
const COMPILED_PLUGIN_PATH = path.join(
  REPO_ROOT,
  '.js/plugins/japanese/novelup.js',
);

// Synthetic HTML fixtures mirroring the real novelup.plus markup
const RANKING_PAGE_HTML = `
<html>
<head><title>総合 応援ランキング - 日間 | 小説投稿サイトノベルアップ＋</title></head>
<body>
  <div class="story_card">
    <img src="/uploads/cover/101.jpg" alt="cover" />
    <p class="story_name"><a href="https://novelup.plus/story/759726165">白衣のすきま日常録</a></p>
    <p class="story_author_name"><a href="https://novelup.plus/user/813181327/profile">灯里</a></p>
    <p class="story_genre essay">エッセイ/評論/コラム</p>
    <p class="story_episode_count">66話</p>
  </div>
  <div class="story_card">
    <img src="https://novelup.plus/s3/stamp/8007.png" alt="stamp" />
    <p class="story_name"><a href="https://novelup.plus/story/590182848">冥界往還奇譚</a></p>
    <p class="story_author_name"><a href="https://novelup.plus/user/813181327/profile">灯里</a></p>
  </div>
  <div class="story_card">
    <p class="story_name"><a href="https://novelup.plus/story/759726165?ref=dup">白衣のすきま日常録</a></p>
  </div>
</body>
</html>
`;

const SEARCH_SUMALLY_HTML = `
<html>
<head><title>検索結果 | 小説投稿サイトノベルアップ＋</title></head>
<body>
  <div class="sumally ">
    <p class="story_name"><a href="https://novelup.plus/story/439593115">灯里の5～7行小説</a></p>
    <p class="story_author_name"><a href="https://novelup.plus/user/813181327/profile">灯里</a></p>
    <p class="read_button"><a href="https://novelup.plus/story/439593115" class="button"><span>この作品を読む</span></a></p>
  </div>
</body>
</html>
`;

const TOC_PAGE_1 = `
<html>
<head>
  <title>白衣のすきま日常録 | ノベルアップ＋</title>
  <meta property="og:image" content="https://novelup.plus/uploads/og/759726165.png" />
</head>
<body>
  <h1 class="storyTitle">白衣のすきま日常録</h1>
  <a class="storyAuthor" href="https://novelup.plus/user/813181327/profile">灯里</a>
  <p class="state_lamp d-flex flex-wrap gap-4">
    <span class="private essay">エッセイ/評論/コラム</span>
    <span class="private">長編</span>
    <span class="private">連載中</span>
  </p>
  <p class="totalEpisode">総エピソード数：102話</p>
  <div class="novel_synopsis">
    <p>医療現場のドタバタ、しんみり、ホラー
二行目</p>
  </div>
  <table class="storyMeta">
    <tr><th>タグ</th><td><a href="https://novelup.plus/search?q=%E5%8C%BB%E7%99%82&amp;search[tag]=1">医療</a><a href="https://novelup.plus/search?q=%E3%83%9B%E3%83%A9%E3%83%BC&amp;search[tag]=1">ホラー</a></td></tr>
    <tr><th>セルフレイティング</th><td>残酷描写あり<br>暴力描写あり</td></tr>
    <tr><th>初掲載日</th><td>2024年5月29日 7時34分</td></tr>
    <tr><th>最終更新日</th><td>2026年11月16日 8時15分</td></tr>
    <tr><th>文字数</th><td>46,844文字</td></tr>
    <tr><th>応援ポイント</th><td>1,234</td></tr>
  </table>
  <nav class="pagination_wrapper">
    <ul class="pagination">
      <li><span class="page">1-100件</span></li>
      <li class="active" aria-current="page"><span>1</span></li>
      <li><a href="https://novelup.plus/story/759726165?p=2">2</a></li>
      <li><a href="https://novelup.plus/story/759726165?p=2" aria-label="最後のページへ">&rsaquo;&rsaquo;</a></li>
    </ul>
  </nav>
  <div class="episodeList">
    <div class="episodeListItem chapter">第一部</div>
    <div class="episodeListItem ">
      <a class="episodeTitle" href="https://novelup.plus/story/759726165/907418396" data-number="001">心臓に悪い</a>
      <div class="episodeDate"><p class="publishDate">24/5/29 7:36</p></div>
    </div>
    <div class="episodeListItem ">
      <a class="episodeTitle" href="https://novelup.plus/story/759726165/971245150" data-number="002">可愛いんだかなんだか……</a>
      <div class="episodeDate"><p class="publishDate">26/11/16 8:15</p></div>
    </div>
  </div>
</body>
</html>
`;

const TOC_PAGE_2 = `
<html>
<body>
  <nav class="pagination_wrapper">
    <ul class="pagination">
      <li><span class="page">101-102件</span></li>
      <li><a href="https://novelup.plus/story/759726165?p=1">1</a></li>
      <li class="active" aria-current="page"><span>2</span></li>
    </ul>
  </nav>
  <div class="episodeList">
    <div class="episodeListItem ">
      <a class="episodeTitle" href="https://novelup.plus/story/759726165/122387897" data-number="003">公衆電話</a>
      <div class="episodeDate"><p class="publishDate">26/11/16 8:20</p></div>
    </div>
  </div>
</body>
</html>
`;

const SHORT_TOC = `
<html>
<body>
  <h1 class="storyTitle">自惚れ</h1>
  <a class="storyAuthor" href="https://novelup.plus/user/891476674/profile">ぴろわんこ</a>
  <p class="state_lamp"><span class="private">短編</span><span class="private">完結済</span></p>
  <p class="totalEpisode">総エピソード数：1話</p>
  <div class="novel_synopsis"><p>酒を飲んで、調子に乗った男がいました。</p></div>
  <div class="episodeList">
    <div class="episodeListItem ">
      <a class="episodeTitle" href="https://novelup.plus/story/874968302/766439560" data-number="">心</a>
      <div class="episodeDate"><p class="publishDate">26/11/16 8:15</p></div>
    </div>
  </div>
</body>
</html>
`;

const EPISODE_HTML = `
<html>
<body>
  <div class="novel_foreword"><p>前書きの一行目
前書きの二行目</p></div>
  <div class="episode_title"><h1>心臓に悪い</h1></div>
  <div class="content">
    <p id="episode_content">本文の一行目

本文の二行目<ruby><rb>漢字</rb><rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>
<span class="illust"><img src="/uploads/1/2.jpg" alt="挿絵"></span>
</p>
  </div>
  <div class="novel_afterword"><p class="afterword">後書きの一行目
後書きの二行目</p></div>
  <div class="comment_item">
    <img src="https://novelup.plus/s3/stamp/8007.png" alt="スタンプ">
  </div>
</body>
</html>
`;

function makeResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name => headers[name.toLowerCase()] ?? null,
    },
    text: async () => body,
  };
}

async function createPluginWithRoutes(routes) {
  const requestedUrls = [];
  const plugin = await loadPluginInstance(PLUGIN_PATH, {
    overrides: {
      '@libs/fetch': {
        fetchApi: async url => {
          requestedUrls.push(url);
          const handler = routes[url];
          if (typeof handler === 'function') return handler(url);
          if (handler) return handler;
          return makeResponse('Not Found', 404);
        },
      },
    },
  });
  return { plugin, requestedUrls };
}

describe('NovelUp+ plugin', () => {
  it('exposes expected metadata and filters', async () => {
    const { plugin } = await createPluginWithRoutes({});

    assert.equal(plugin.id, 'novelup');
    assert.equal(plugin.name, 'NovelUp+');
    assert.equal(plugin.site, 'https://novelup.plus/');
    assert.equal(plugin.icon, 'src/jp/novelup/icon.png');
    assert.equal(plugin.version, '1.1.0');
    assert.ok(plugin.filters.genre.options.length >= 15);
    assert.equal(plugin.filters.period.options.length, 5);
    assert.equal(plugin.filters.tag.type, 'Text');
    assert.equal(plugin.filters.tag.value, '');
    assert.equal(plugin.filters.popularTag.type, 'Picker');
    assert.equal(plugin.filters.popularTag.value, 'none');
    assert.ok(plugin.filters.popularTag.options.length >= 10);
  });

  it('parses ranking pages, deduplicates, ignores stamps, and supports latest novels', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://novelup.plus/ranking/high-fantasy/week?p=2':
        makeResponse(RANKING_PAGE_HTML),
      'https://novelup.plus/ranking/high-fantasy/week?p=3': makeResponse(
        'Not Found',
        404,
      ),
      'https://novelup.plus/search?p=1': makeResponse(SEARCH_SUMALLY_HTML),
    });

    const ranking = await plugin.popularNovels(2, {
      showLatestNovels: false,
      filters: {
        genre: { value: 'high-fantasy' },
        period: { value: 'week' },
      },
    });
    assert.deepEqual(ranking, [
      {
        name: '白衣のすきま日常録',
        path: 'story/759726165',
        cover: 'https://novelup.plus/uploads/cover/101.jpg',
      },
      {
        name: '冥界往還奇譚',
        path: 'story/590182848',
      },
    ]);

    const pastEnd = await plugin.popularNovels(3, {
      showLatestNovels: false,
      filters: {
        genre: { value: 'high-fantasy' },
        period: { value: 'week' },
      },
    });
    assert.deepEqual(pastEnd, []);

    const latest = await plugin.popularNovels(1, {
      showLatestNovels: true,
      filters: {
        genre: { value: 'all' },
        period: { value: 'day' },
      },
    });
    assert.deepEqual(latest, [
      {
        name: '灯里の5～7行小説',
        path: 'story/439593115',
      },
    ]);
    assert.ok(requestedUrls.includes('https://novelup.plus/search?p=1'));
  });

  it('searches novels with encoded query and skips blank searches', async () => {
    const { plugin, requestedUrls } = await createPluginWithRoutes({
      'https://novelup.plus/search?q=%E7%95%B0%E4%B8%96%E7%95%8C&search[story]=1&p=1':
        makeResponse(SEARCH_SUMALLY_HTML),
    });

    assert.deepEqual(await plugin.searchNovels('   ', 1), []);
    assert.equal(requestedUrls.length, 0);

    const results = await plugin.searchNovels('異世界', 1);
    assert.deepEqual(results, [
      {
        name: '灯里の5～7行小説',
        path: 'story/439593115',
      },
    ]);
  });

  it('supports tag search via filters (text input & popular tag picker) and # / tag: prefixes', async () => {
    const tagMedicalUrl = `https://novelup.plus/search?q=${encodeURIComponent('医療')}&search[tag]=1&p=1`;
    const tagMedicalPage2Url = `https://novelup.plus/search?q=${encodeURIComponent('医療')}&search[tag]=1&p=2`;
    const tagMultiUrl = `https://novelup.plus/search?q=${encodeURIComponent('医療 ホラー')}&search[tag]=1&p=1`;
    const tagZamaaUrl = `https://novelup.plus/search?q=${encodeURIComponent('ざまぁ')}&search[tag]=1&p=1`;
    const rankingUrl = 'https://novelup.plus/ranking/all/day';

    const { plugin, requestedUrls } = await createPluginWithRoutes({
      [tagMedicalUrl]: makeResponse(SEARCH_SUMALLY_HTML),
      [tagMedicalPage2Url]: makeResponse('Not Found', 404),
      [tagMultiUrl]: makeResponse(SEARCH_SUMALLY_HTML),
      [tagZamaaUrl]: makeResponse(SEARCH_SUMALLY_HTML),
      [rankingUrl]: makeResponse(RANKING_PAGE_HTML),
    });

    // Empty prefix searches return [] without hitting the network
    assert.deepEqual(await plugin.searchNovels('#', 1), []);
    assert.deepEqual(await plugin.searchNovels('tag:   ', 1), []);
    assert.equal(requestedUrls.length, 0);

    // # prefix and tag: prefix route to search[tag]=1
    const hashResults = await plugin.searchNovels('#医療', 1);
    assert.equal(hashResults.length, 1);
    assert.ok(requestedUrls.includes(tagMedicalUrl));

    const prefixResults = await plugin.searchNovels('tag:医療', 1);
    assert.equal(prefixResults.length, 1);
    assert.deepEqual(await plugin.searchNovels('#医療', 2), []);

    // Custom tag filter normalizes # prefix and full-width spaces and overrides popularTag & showLatestNovels
    const customResults = await plugin.popularNovels(1, {
      showLatestNovels: true,
      filters: {
        genre: { value: 'all' },
        period: { value: 'day' },
        tag: { value: '#医療\u3000ホラー' },
        popularTag: { value: 'ざまぁ' },
      },
    });
    assert.equal(customResults.length, 1);
    assert.ok(requestedUrls.includes(tagMultiUrl));

    // Popular tag picker runs when custom tag is blank
    const popularResults = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        genre: { value: 'all' },
        period: { value: 'day' },
        tag: { value: '' },
        popularTag: { value: 'ざまぁ' },
      },
    });
    assert.equal(popularResults.length, 1);
    assert.ok(requestedUrls.includes(tagZamaaUrl));

    // popularTag 'none' with empty tag falls back to ranking
    const fallbackResults = await plugin.popularNovels(1, {
      showLatestNovels: false,
      filters: {
        genre: { value: 'all' },
        period: { value: 'day' },
        tag: { value: '  ' },
        popularTag: { value: 'none' },
      },
    });
    assert.equal(fallbackResults.length, 2);
    assert.ok(requestedUrls.includes(rankingUrl));
  });

  it('parses novel metadata and paginated TOC across multiple pages', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/759726165': makeResponse(TOC_PAGE_1),
      'https://novelup.plus/story/759726165?p=2': makeResponse(TOC_PAGE_2),
    });

    const novel = await plugin.parseNovel('/story/759726165/');
    assert.equal(novel.path, 'story/759726165');
    assert.equal(novel.name, '白衣のすきま日常録');
    assert.equal(novel.author, '灯里');
    assert.equal(novel.cover, 'https://novelup.plus/uploads/og/759726165.png');
    assert.equal(novel.status, 'Ongoing');
    assert.equal(novel.summary, '医療現場のドタバタ、しんみり、ホラー\n二行目');
    assert.equal(
      novel.genres,
      'エッセイ/評論/コラム, 医療, ホラー, 残酷描写あり, 暴力描写あり',
    );
    assert.deepEqual(novel.info, [
      { label: 'First Published', value: '2024年5月29日 7時34分' },
      { label: 'Last Updated', value: '2026年11月16日 8時15分' },
      { label: 'Characters', value: '46,844文字' },
      { label: 'Support Points', value: '1,234' },
    ]);
    assert.deepEqual(novel.chapters, [
      {
        name: '001 心臓に悪い',
        path: 'story/759726165/907418396',
        releaseTime: '2024-05-29',
        chapterNumber: 1,
      },
      {
        name: '002 可愛いんだかなんだか……',
        path: 'story/759726165/971245150',
        releaseTime: '2026-11-16',
        chapterNumber: 2,
      },
      {
        name: '003 公衆電話',
        path: 'story/759726165/122387897',
        releaseTime: '2026-11-16',
        chapterNumber: 3,
      },
    ]);
  });

  it('parses short completed stories with empty data-number', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/874968302': makeResponse(SHORT_TOC),
    });

    const novel = await plugin.parseNovel('story/874968302');
    assert.equal(novel.status, 'Completed');
    assert.deepEqual(novel.chapters, [
      {
        name: '心',
        path: 'story/874968302/766439560',
        releaseTime: '2026-11-16',
        chapterNumber: 1,
      },
    ]);
  });

  it('parses chapter content preserving ruby, line breaks, illustrations, foreword, and afterword without stamps', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/759726165/907418396':
        makeResponse(EPISODE_HTML),
    });

    const html = await plugin.parseChapter('story/759726165/907418396');
    assert.ok(html.includes('<h2>心臓に悪い</h2>'));
    assert.ok(html.includes('<p>前書きの一行目</p>\n<p>前書きの二行目</p>'));
    assert.ok(
      html.includes('<p>本文の一行目</p>\n<p><br /></p>\n<p>本文の二行目'),
    );
    assert.ok(
      html.includes(
        '<ruby><rb>漢字</rb><rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>',
      ),
    );
    assert.ok(
      html.includes(
        '<p><span class="illust"><img src="https://novelup.plus/uploads/1/2.jpg" alt="挿絵"></span></p>',
      ),
    );
    assert.ok(html.includes('<p>後書きの一行目</p>\n<p>後書きの二行目</p>'));
    assert.ok(!html.includes('<p><p>'));
    assert.ok(!html.includes('stamp/8007.png'));
  });

  it('splits <br>, CRLF, and mixed blocks into distinct <p> paragraphs without breaking ruby, tags, or Japanese indents', async () => {
    const mixedEpisodeHtml = `
<html>
<body>
  <div class="episode_title"><h1>テスト話</h1></div>
  <div class="content">
    <p id="episode_content">

\u3000第一段落<br>
第二段落<br /><br />第三段落\r\n\r\n\r\n\r\n第四段落<ruby>
  <rb>魔法</rb><rt>まほう</rt>
</ruby>
<img
  src="/uploads/9/9.png"
  alt="絵"
/>

    </p>
  </div>
</body>
</html>
`;
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/1/2': makeResponse(mixedEpisodeHtml),
    });

    const html = await plugin.parseChapter('story/1/2');
    assert.ok(html.includes('<p>\u3000第一段落</p>'));
    assert.ok(html.includes('<p>第二段落</p>'));
    assert.ok(html.includes('<p>第三段落</p>'));
    assert.ok(
      html.includes(
        '<p>\u3000第一段落</p>\n<p>第二段落</p>\n<p><br /></p>\n<p>第三段落</p>',
      ),
    );
    // Multiple consecutive blank lines are capped at two spacer paragraphs
    assert.ok(
      html.includes(
        '<p>第三段落</p>\n<p><br /></p>\n<p><br /></p>\n<p>第四段落<ruby>',
      ),
    );
    // Multi-line ruby and img tags stay intact inside single <p> blocks
    assert.ok(
      html.includes(
        '<p><img src="https://novelup.plus/uploads/9/9.png" alt="絵"></p>',
      ),
    );
    // Flat top-level <p> tags (no outer episode_content div wrapper)
    assert.ok(!html.includes('<div class="episode_content">'));
    assert.ok(!html.includes('<p><br /></p></div>'));
    // No nested <p><p>
    assert.ok(!html.includes('<p><p>'));
  });

  it('unwraps multiline spans, handles entity/Unicode line breaks, and ignores unclosed <ruby>', async () => {
    const edgeHtml = `
<html>
<body>
  <div class="episode_title"><h1>●016 フレームギア演習・実技</h1></div>
  <div class="content">
    <p id="episode_content"><span>「油断していると怪我をしますよ」&#10;&#10;\u3000丸い卵が横倒しに並んだようなフレームユニットの前で。\u2028\u3000フレームギアを操縦できる。</span></p>
  </div>
</body>
</html>
`;
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/702598705/121320991': makeResponse(edgeHtml),
    });

    const html = await plugin.parseChapter('story/702598705/121320991');
    assert.equal(
      html,
      [
        '<h2>●016 フレームギア演習・実技</h2>',
        '<p>「油断していると怪我をしますよ」</p>',
        '<p><br /></p>',
        '<p>\u3000丸い卵が横倒しに並んだようなフレームユニットの前で。</p>',
        '<p>\u3000フレームギアを操縦できる。</p>',
      ].join('\n'),
    );
    assert.ok(!html.includes('<span>'));
    assert.ok(!html.includes('<div'));
  });

  it('preserves paragraphs on Tadami/Jsoup-style cheerio shims where clone()/html()/$.html() collapse newlines', async () => {
    const cheerio = await import('cheerio');
    const collapseWs = s =>
      typeof s === 'string' ? s.replace(/[ \t\r\n]+/g, ' ') : s;

    // Mimics Tadami's NovelJsRuntime.kt + NovelJsDomStore.kt:
    // - Element.html() / Element.outerHtml() / clone() use Jsoup prettyPrint(true),
    //   which collapses raw `\n` inside `<p>` into single spaces.
    // - contents().toArray() exposes raw TextNode.wholeText via `node.data` and
    //   uses opaque `{ handle, type, tagName, name, attribs }` objects.
    const tadamiCheerio = {
      load(html) {
        const real$ = cheerio.load(html);
        const nodes = [];
        const wrapHandle = h => {
          const el = real$(nodes[h]);
          const api = {
            length: nodes[h] ? 1 : 0,
            _handles: nodes[h] ? [h] : [],
            first: () => wrapHandle(h),
            text: () => el.text(),
            html: () => collapseWs(el.html() || ''),
            attr: (name, val) =>
              val === undefined ? el.attr(name) : (el.attr(name, val), api),
            find: sel => {
              const found = el.find(sel).toArray();
              const ids = found.map(n => {
                nodes.push(n);
                return nodes.length - 1;
              });
              return wrapMulti(ids);
            },
            contents: () => {
              const kids = el.contents().toArray();
              const ids = kids.map(n => {
                nodes.push(n);
                return nodes.length - 1;
              });
              return wrapMulti(ids);
            },
            clone: () => {
              const outer = collapseWs(real$.html(el) || '');
              const cloned$ = cheerio.load(outer);
              const root = cloned$('html')[0];
              nodes.push(root);
              return wrapHandle(nodes.length - 1);
            },
          };
          return api;
        };
        const wrapMulti = ids => {
          const api = {
            length: ids.length,
            _handles: ids,
            first: () => (ids.length ? wrapHandle(ids[0]) : wrapMulti([])),
            text: () => ids.map(i => real$(nodes[i]).text()).join(''),
            html: () =>
              ids.length ? collapseWs(real$(nodes[ids[0]]).html() || '') : null,
            attr: (name, val) => {
              if (!ids.length) return val === undefined ? undefined : api;
              const firstEl = real$(nodes[ids[0]]);
              if (val === undefined) return firstEl.attr(name);
              firstEl.attr(name, val);
              return api;
            },
            hasClass: cls =>
              ids.length ? real$(nodes[ids[0]]).hasClass(cls) : false,
            each: fn => {
              ids.forEach((id, idx) => {
                const w = wrapHandle(id);
                fn.call(w, idx, w);
              });
              return api;
            },
            toArray: () =>
              ids.map(id => {
                const n = nodes[id];
                const isText = n.type === 'text';
                const tagName = isText ? '' : n.name || '';
                const obj = {
                  handle: id,
                  type: isText ? 'text' : tagName ? 'tag' : 'comment',
                  tagName,
                  name: tagName,
                  attribs: isText ? {} : { ...(n.attribs || {}) },
                };
                if (isText) obj.data = n.data;
                return obj;
              }),
            contents: () => {
              const out = [];
              ids.forEach(id => {
                real$(nodes[id])
                  .contents()
                  .toArray()
                  .forEach(n => {
                    nodes.push(n);
                    out.push(nodes.length - 1);
                  });
              });
              return wrapMulti(out);
            },
            remove: () => {
              ids.forEach(id => real$(nodes[id]).remove());
              return api;
            },
            find: sel => {
              const out = [];
              ids.forEach(id => {
                real$(nodes[id])
                  .find(sel)
                  .toArray()
                  .forEach(n => {
                    nodes.push(n);
                    out.push(nodes.length - 1);
                  });
              });
              return wrapMulti(out);
            },
          };
          return api;
        };
        const $ = selector => {
          if (typeof selector === 'string') {
            const ids = real$(selector)
              .toArray()
              .map(n => {
                nodes.push(n);
                return nodes.length - 1;
              });
            return wrapMulti(ids);
          }
          if (selector && typeof selector.handle === 'number') {
            return wrapHandle(selector.handle);
          }
          return wrapMulti([]);
        };
        $.html = sel => {
          if (sel && sel._handles && sel._handles.length) {
            return collapseWs(real$.html(nodes[sel._handles[0]]) || '');
          }
          if (sel && typeof sel.handle === 'number') {
            return collapseWs(real$.html(nodes[sel.handle]) || '');
          }
          return collapseWs(real$.html() || '');
        };
        return $;
      },
    };

    const tadamiPlugin = await loadPluginInstance(PLUGIN_PATH, {
      overrides: {
        cheerio: tadamiCheerio,
        '@libs/fetch': {
          fetchApi: async url => {
            if (url === 'https://novelup.plus/story/702598705/121320991') {
              return makeResponse(`
<html><body>
  <div class="episode_title"><h1>●016 フレームギア演習・実技</h1></div>
  <div class="content">
    <p id="episode_content">「油断していると怪我をしますよ」

\u3000丸い卵が横倒しに並んだようなフレームユニットの前で、ソフィ先生が私たちに注意を促す。
\u3000フレームギアを仮想空間で擬似的に操縦できるフレームユニットの中は、『<ruby><rb>機導者</rb><rp>(</rp><rt>トルーパー</rt><rp>)</rp></ruby>』となるのだ。

\u3000フレームユニットが置かれているこの訓練室はかなり広い。</p>
  </div>
</body></html>`);
            }
            if (url === 'https://novelup.plus/story/702598705') {
              return makeResponse(TOC_PAGE_1);
            }
            return makeResponse('Not Found', 404);
          },
        },
      },
    });

    const html = await tadamiPlugin.parseChapter('story/702598705/121320991');
    assert.equal(
      html,
      [
        '<h2>●016 フレームギア演習・実技</h2>',
        '<p>「油断していると怪我をしますよ」</p>',
        '<p><br /></p>',
        '<p>\u3000丸い卵が横倒しに並んだようなフレームユニットの前で、ソフィ先生が私たちに注意を促す。</p>',
        '<p>\u3000フレームギアを仮想空間で擬似的に操縦できるフレームユニットの中は、『<ruby><rb>機導者</rb><rp>(</rp><rt>トルーパー</rt><rp>)</rp></ruby>』となるのだ。</p>',
        '<p><br /></p>',
        '<p>\u3000フレームユニットが置かれているこの訓練室はかなり広い。</p>',
      ].join('\n'),
    );

    const novel = await tadamiPlugin.parseNovel('story/702598705');
    assert.equal(novel.summary, '医療現場のドタバタ、しんみり、ホラー\n二行目');
  });

  it('preserves blank <p><br></p> spacers and unwraps multiline spans starting with <ruby>', async () => {
    const htmlFixture = `
<html><body>
  <div class="episode_title"><h1>テスト</h1></div>
  <div id="episode_content">
    <p>一行目</p>
    <p><br></p>
    <p><span><ruby><rb>機導者</rb><rp>(</rp><rt>トルーパー</rt><rp>)</rp></ruby>の訓練。<br>\u3000次の行。</span></p>
  </div>
</body></html>`;
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/story/1/9': makeResponse(htmlFixture),
    });

    const html = await plugin.parseChapter('story/1/9');
    assert.equal(
      html,
      [
        '<h2>テスト</h2>',
        '<p>一行目</p>',
        '<p><br /></p>',
        '<p><ruby><rb>機導者</rb><rp>(</rp><rt>トルーパー</rt><rp>)</rp></ruby>の訓練。</p>',
        '<p>\u3000次の行。</p>',
      ].join('\n'),
    );
  });

  it('detects AWS WAF challenges and directs user to WebView', async () => {
    const { plugin } = await createPluginWithRoutes({
      'https://novelup.plus/ranking/all/day': makeResponse('', 202, {
        'x-amzn-waf-action': 'challenge',
      }),
      'https://novelup.plus/story/123': makeResponse(
        '<html><script>window.gokuProps={};</script></html>',
        200,
      ),
    });

    await assert.rejects(
      () =>
        plugin.popularNovels(1, {
          showLatestNovels: false,
          filters: { genre: { value: 'all' }, period: { value: 'day' } },
        }),
      /AWS WAF|WebView/i,
    );

    await assert.rejects(
      () => plugin.parseNovel('story/123'),
      /AWS WAF|WebView/i,
    );
  });

  it('resolves novel and chapter paths consistently', async () => {
    const { plugin } = await createPluginWithRoutes({});

    assert.equal(
      plugin.resolveUrl('/story/759726165/'),
      'https://novelup.plus/story/759726165',
    );
    assert.equal(
      plugin.resolveUrl('story/759726165/907418396'),
      'https://novelup.plus/story/759726165/907418396',
    );
    assert.equal(
      plugin.resolveUrl('https://novelup.plus/story/759726165?p=2'),
      'https://novelup.plus/story/759726165',
    );
  });

  it('compiles to ES5/CommonJS bundle under .js/plugins/japanese/novelup.js', () => {
    assert.ok(fs.existsSync(COMPILED_PLUGIN_PATH));
    const code = fs.readFileSync(COMPILED_PLUGIN_PATH, 'utf8');
    assert.ok(code.includes('novelup'));
    assert.ok(code.includes('@libs/fetch'));
    assert.ok(code.includes('cheerio'));
    assert.ok(code.includes('@libs/filterInputs'));
    assert.ok(code.includes('@libs/novelStatus'));
  });
});
