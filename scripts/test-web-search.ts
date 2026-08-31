import assert from 'node:assert/strict';

process.env.EMBEDDING_BASE_URL ||= 'http://embedding.test/v1';
process.env.EMBEDDING_MODEL ||= 'test-embedding';
process.env.LLM_BASE_URL ||= 'http://llm.test/v1';
process.env.LLM_MODEL ||= 'test-llm';

const { config } = await import('../src/config.js');
const { parseDuckDuckGoResults, searchWeb } = await import('../src/services/webSearch.js');

const html = `
  <div class="result results_links">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fguide%3Fa%3D1&amp;rut=x">
        Example &amp; Guide
      </a>
    </h2>
    <a class="result__snippet">A <b>useful</b> result.</a>
  </div>`;

assert.deepEqual(parseDuckDuckGoResults(html), [
  {
    title: 'Example & Guide',
    url: 'https://example.com/guide?a=1',
    snippet: 'A useful result.',
  },
]);

config.webSearch.tavilyKey = 'invalid-test-key';
config.webSearch.braveKey = '';
config.webSearch.searxngUrl = '';
config.webSearch.duckDuckGoEnabled = true;
config.webSearch.cacheTtlMs = 60_000;

const originalFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (input): Promise<Response> => {
  calls++;
  const url = String(input);
  if (url.includes('tavily.com')) return new Response('', { status: 401 });
  if (url.includes('duckduckgo.com')) return new Response(html, { status: 200 });
  throw new Error(`unexpected URL: ${url}`);
};

try {
  const first = await searchWeb('fallback-test-unique-query', 5);
  assert.equal(first.provider, 'duckduckgo');
  assert.equal(first.degraded, true);
  assert.equal(first.cached, false);
  assert.equal(first.results.length, 1);
  assert.equal(first.offset, 0);
  assert.equal(first.hasMore, false, '不足一页说明没有下一页');
  assert.equal(calls, 2, '401 不应重试，应直接降级到 DuckDuckGo');

  const second = await searchWeb('fallback-test-unique-query', 5);
  assert.equal(second.cached, true);
  assert.equal(calls, 2, '相同查询应命中进程内缓存');

  const paged = await searchWeb('fallback-test-unique-query', 5, 5);
  assert.equal(paged.offset, 5);
  assert.ok(calls > 2, '换一页不应命中上一页的缓存');
} finally {
  globalThis.fetch = originalFetch;
}

// DuckDuckGo html 版被反爬拦截时，应自动改用 lite 版
config.webSearch.tavilyKey = '';
const liteHtml = `
  <a class="result-link" href="https://example.org/lite">Lite &amp; Result</a>
  <td class="result-snippet">Lite snippet.</td>`;
const requested: string[] = [];
globalThis.fetch = async (input, init): Promise<Response> => {
  const url = String(input);
  requested.push(url);
  assert.equal((init as RequestInit | undefined)?.method, 'POST', 'DuckDuckGo 应走 POST');
  if (url.includes('html.duckduckgo.com')) {
    return new Response('<div>Please solve this captcha to continue</div>', { status: 200 });
  }
  if (url.includes('lite.duckduckgo.com')) return new Response(liteHtml, { status: 200 });
  throw new Error(`unexpected URL: ${url}`);
};

try {
  const viaLite = await searchWeb('lite-fallback-unique-query', 5);
  assert.equal(viaLite.provider, 'duckduckgo');
  assert.deepEqual(viaLite.results, [
    { title: 'Lite & Result', url: 'https://example.org/lite', snippet: 'Lite snippet.' },
  ]);
  assert.ok(
    requested.some((u) => u.includes('lite.duckduckgo.com')),
    'html 版被拦截后应回退到 lite 版',
  );
} finally {
  globalThis.fetch = originalFetch;
}

// 429 会退避重试，401 不会
const bodyOf = (init: RequestInit | undefined): URLSearchParams =>
  new URLSearchParams(String(init?.body ?? ''));
let rateLimited = 0;
globalThis.fetch = async (input, init): Promise<Response> => {
  const url = String(input);
  if (url.includes('html.duckduckgo.com')) {
    rateLimited++;
    // 第一次限流，之后正常返回，同时校验翻页参数确实带上了
    if (rateLimited === 1) return new Response('', { status: 429, headers: { 'retry-after': '0' } });
    assert.equal(bodyOf(init as RequestInit).get('s'), '10', '翻页应带上 s 参数');
    return new Response(html, { status: 200 });
  }
  throw new Error(`unexpected URL: ${url}`);
};

try {
  const retried = await searchWeb('retry-unique-query', 10, 10);
  assert.equal(retried.results.length, 1);
  assert.equal(retried.offset, 10);
  assert.equal(rateLimited, 2, '429 应重试一次后成功');
} finally {
  globalThis.fetch = originalFetch;
}

// 翻页钉住 provider：钉住的引擎失败时不偷偷换引擎，而是报错让用户重试
config.webSearch.tavilyKey = 'invalid-test-key';
config.webSearch.duckDuckGoEnabled = true;
const touched: string[] = [];
globalThis.fetch = async (input): Promise<Response> => {
  const url = String(input);
  touched.push(url);
  if (url.includes('tavily.com')) return new Response('', { status: 401 });
  if (url.includes('duckduckgo.com')) return new Response(html, { status: 200 });
  throw new Error(`unexpected URL: ${url}`);
};

try {
  // 不钉：tavily 401 后照常降级到 duckduckgo
  const free = await searchWeb('pin-unique-query', 5, 0, undefined, null);
  assert.equal(free.provider, 'duckduckgo');

  // 钉住 duckduckgo：不该再碰 tavily
  touched.length = 0;
  const pinned = await searchWeb('pin-unique-query-2', 5, 5, undefined, 'duckduckgo');
  assert.equal(pinned.provider, 'duckduckgo');
  assert.equal(pinned.results.length, 1);
  assert.ok(
    touched.every((u) => u.includes('duckduckgo.com')),
    '钉住 duckduckgo 后不应再请求其它引擎',
  );

  // 钉住 tavily：它 401 了也不能降级到 duckduckgo，必须抛错
  touched.length = 0;
  await assert.rejects(
    () => searchWeb('pin-unique-query-3', 5, 5, undefined, 'tavily'),
    /全网检索失败/,
    '钉住的引擎失败时应报错而不是换引擎',
  );
  assert.ok(
    touched.every((u) => u.includes('tavily.com')),
    '钉住 tavily 失败后不应偷偷降级',
  );

  // 钉住一个没配置的引擎：直接提示重新搜索
  await assert.rejects(
    () => searchWeb('pin-unique-query-4', 5, 5, undefined, 'brave'),
    /请重新发起一次搜索/,
  );
} finally {
  globalThis.fetch = originalFetch;
}

console.log('✓ web search fallback, paging, provider pinning, retry, DuckDuckGo parser, and cache');
