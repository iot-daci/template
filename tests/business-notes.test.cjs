// 从 workflow 提取实际执行脚本，用模拟 API 验证评论副作用与失败保护。
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const workflow = readFileSync(path.join(__dirname, '../.github/workflows/claude-pr-business-notes.yml'), 'utf8');
const script = workflow.split('          script: |\n')[1]
  .split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'fetch', 'process', script);

async function run(options = {}) {
  const pr = {
    state: 'open', merged: false, draft: false, title: '卡片调整', body: '## Changelog\n无需持卡人',
    head: { sha: 'abc123', repo: { full_name: 'org/vcard' } },
    base: { sha: 'base123' },
    ...options.pr,
  };
  const writes = [];
  const sources = [];
  let reads = 0;
  let requests = 0;
  const github = {
    rest: {
      pulls: {
        listFiles: async ({ page }) => {
          assert.equal(options.checkDiff, true);
          if (options.filesError) {
            throw new Error('GitHub unavailable');
          }
          return { data: (options.files || []).slice((page - 1) * 100, page * 100) };
        },
        get: async params => {
          if (params.mediaType?.format === 'diff') {
            throw new Error('业务说明不应读取 diff');
          }
          return { data: reads++ === 0 ? pr : { ...pr, ...options.latest } };
        },
      },
      issues: {
        listComments: 'listComments',
        createComment: async value => writes.push({ kind: 'create', ...value }),
        updateComment: async value => writes.push({ kind: 'update', ...value }),
      },
    },
    paginate: async () => options.comments || [],
  };
  const fetch = async (url, request) => {
    requests++;
    if (options.failCall === requests) {
      throw new Error('API unavailable');
    }
    sources.push(JSON.parse(JSON.parse(request.body).messages[0].content));
    assert.equal(url.href, 'https://api.anthropic.com/v1/messages');
    assert.equal(JSON.parse(request.body).model, 'test-model');
    return {
      ok: !options.httpError, status: 503,
      json: async () => ({
        stop_reason: options.stopReason || 'end_turn',
        content: [{ type: 'text', text: options.notes ?? '### 卡片调整\n- 变化内容：无需关联持卡人。' }],
      }),
    };
  };
  try {
    await execute(github, {
      eventName: options.eventName || 'pull_request',
      repo: { owner: 'org', repo: 'vcard' }, serverUrl: 'https://github.com', runId: 1,
    }, { info() {} }, fetch, {
      env: { CHECK_DIFF: String(options.checkDiff || false), PR_NUMBER: options.number || '12', PRODUCT_NAME: 'VCard', CLAUDE_MODEL: 'test-model' },
    });
    return { writes, requests, sources };
  } catch (error) {
    return { writes, requests, sources, error };
  }
}

test('creates a marked business comment with commit evidence', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.equal(result.writes.length, 1);
  assert.equal(result.writes[0].kind, 'create');
  assert.match(result.writes[0].body, /^<!-- claude-business-notes -->/);
  assert.match(result.writes[0].body, /abc123/);
  assert.ok(result.writes[0].body.includes('## 业务发布说明 · [PR #12](https://github.com/org/vcard/pull/12)'));
});

test('updates only the marked GitHub Actions bot comment', async () => {
  const body = '<!-- claude-business-notes -->\nold';
  const result = await run({ comments: [
    { id: 1, body, user: { type: 'User', login: 'someone' } },
    { id: 2, body, user: { type: 'Bot', login: 'other[bot]' } },
    { id: 3, body, user: { type: 'Bot', login: 'github-actions[bot]' } },
  ] });
  assert.ifError(result.error);
  assert.equal(result.writes[0].kind, 'update');
  assert.equal(result.writes[0].comment_id, 3);
});

for (const [name, pr] of Object.entries({
  draft: { draft: true }, closed: { state: 'closed' },
  fork: { head: { sha: 'abc123', repo: { full_name: 'other/vcard' } } },
})) {
  test(`skips ${name} without calling Claude`, async () => {
    const result = await run({ pr });
    assert.ifError(result.error);
    assert.equal(result.requests, 0);
    assert.deepEqual(result.writes, []);
  });
}

for (const [name, latest] of Object.entries({
  commit: { head: { sha: 'new123' } }, body: { body: 'edited' },
  base: { base: { sha: 'newbase' } }, closed: { state: 'closed' }, draft: { draft: true },
})) {
  test(`does not publish when ${name} changes during generation`, async () => {
    const result = await run({ latest });
    assert.ifError(result.error);
    assert.equal(result.requests, 1);
    assert.deepEqual(result.writes, []);
  });
}

for (const [name, options] of Object.entries({
  'API failure': { httpError: true }, 'truncated response': { stopReason: 'max_tokens' },
  'empty response': { notes: '' }, 'oversized changelog': { pr: { body: '## Changelog\n' + 'a'.repeat(300001) } },
  'invalid PR number': { number: 'abc' }, 'missing changelog': { pr: { body: '## Test plan\n测试通过' } },
})) {
  test(`preserves existing comments on ${name}`, async () => {
    const result = await run(options);
    assert.ok(result.error);
    assert.deepEqual(result.writes, []);
  });
}

test('removes generated markers and prevents notification mentions', async () => {
  const result = await run({ notes: '变化 <!-- injected --> @team' });
  assert.ifError(result.error);
  assert.doesNotMatch(result.writes[0].body, /injected|@team/);
});

for (const merged of [false, true]) {
  test(`manual run generates notes for ${merged ? 'merged' : 'closed unmerged'} PR`, async () => {
    const result = await run({
      eventName: 'workflow_dispatch', pr: { state: 'closed', merged },
    });
    assert.ifError(result.error);
    assert.equal(result.writes.length, 1);
    assert.match(result.writes[0].body, merged ? /已合并（不代表已上线）/ : /已关闭（未合并，不代表已发布）/);
  });
}

for (const latest of [{ state: 'open' }, { merged: true }]) {
  test(`manual closed PR run skips changed status ${JSON.stringify(latest)}`, async () => {
    const result = await run({
      eventName: 'workflow_dispatch', pr: { state: 'closed' }, latest,
    });
    assert.ifError(result.error);
    assert.equal(result.requests, 1);
    assert.deepEqual(result.writes, []);
  });
}

test('automatic run still skips merged PR', async () => {
  const result = await run({ pr: { state: 'closed', merged: true } });
  assert.ifError(result.error);
  assert.equal(result.requests, 0);
  assert.deepEqual(result.writes, []);
});

for (const body of [
  '## Changelog\n<!-- 发布说明 -->\n-\n## Test plan\n有测试',
  '## Changelog\n- [ ]\n',
  '```md\n## Changelog\n不是真实标题\n```',
]) {
  test(`rejects empty or absent changelog: ${JSON.stringify(body)}`, async () => {
    const result = await run({ pr: { body } });
    assert.match(result.error.message, /Changelog/);
    assert.equal(result.requests, 0);
    assert.deepEqual(result.writes, []);
  });
}

test('sends only changelog and status, regardless of unrelated PR body size', async () => {
  const changelog = '- 开卡无需关联持卡人。\n### 范围\n- BB 卡';
  const result = await run({ pr: {
    title: '不传给模型的标题',
    body: `<!-- ## Changelog\n忽略 -->\n## cHaNgElOg\r\n<!-- 模板说明 -->\n${changelog}\n## Test plan\n${'x'.repeat(400000)}`,
  } });
  assert.ifError(result.error);
  assert.deepEqual(result.sources, [{ changelog, status: '打开中（尚未合并）' }]);
  assert.match(result.writes[0].body, /仅根据 PR Changelog 自动改写，未分析代码/);
});

test('keeps fenced headings inside changelog without reading following sections', async () => {
  const changelog = '- 调整说明\n```text\n## 示例标题\n```\n- 无对外变更';
  const result = await run({ pr: { body: `## Changelog\n${changelog}\n# Other\nsecret` } });
  assert.ifError(result.error);
  assert.equal(result.sources[0].changelog, changelog);
});

const diffFile = (filename, patch = '@@ -1 +1 @@\n-old\n+new') => ({ filename, patch });

test('automatic runs ignore enhanced flag', async () => {
  const result = await run({ checkDiff: true, filesError: true });
  assert.ifError(result.error);
  assert.equal(result.requests, 1);
  assert.doesNotMatch(result.writes[0].body, /Diff 核对/);
});

test('manual audit filters generated files and identifies missing patches', async () => {
  const result = await run({ eventName: 'workflow_dispatch', checkDiff: true, files: [
    diffFile('api/card.java'), diffFile('pnpm-lock.yaml'), { filename: 'image.png' },
  ] });
  assert.ifError(result.error);
  assert.equal(result.requests, 2);
  assert.deepEqual(result.sources[1].fragments.map(item => item.file), ['api/card.java']);
  assert.match(result.writes[0].body, /部分核对/);
  assert.match(result.writes[0].body, /pnpm-lock.yaml/);
  assert.match(result.writes[0].body, /image.png/);
});

test('large PR respects batch budget and preserves changelog draft', async () => {
  const result = await run({ eventName: 'workflow_dispatch', checkDiff: true,
    files: [diffFile('api/large.java', '中文😀'.repeat(50000))],
  });
  assert.ifError(result.error);
  assert.equal(result.requests, 6); // 草稿 + 4 批核对 + 汇总
  assert.ok(result.sources.slice(1, 5).every(source =>
    Buffer.byteLength(JSON.stringify(source.fragments), 'utf8') < 31000));
  assert.match(result.writes[0].body, /超出预算/);
  assert.match(result.writes[0].body, /变化内容：无需关联持卡人/);
});

for (const options of [{ filesError: true }, { failCall: 2 }]) {
  test(`audit failure still publishes changelog draft: ${JSON.stringify(options)}`, async () => {
    const result = await run({ eventName: 'workflow_dispatch', checkDiff: true,
      files: [diffFile('api/card.java')], ...options,
    });
    assert.ifError(result.error);
    assert.equal(result.writes.length, 1);
    assert.match(result.writes[0].body, /部分核对/);
    assert.match(result.writes[0].body, /变化内容：无需关联持卡人/);
  });
}

test('summary failure preserves batch findings', async () => {
  const result = await run({ eventName: 'workflow_dispatch', checkDiff: true,
    files: [diffFile('api/card.java', 'x'.repeat(40000))], failCall: 4,
  });
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /汇总未完成/);
});

test('enhanced run also rejects stale PR snapshot', async () => {
  const result = await run({ eventName: 'workflow_dispatch', checkDiff: true,
    files: [diffFile('api/card.java')], latest: { body: 'changed' },
  });
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
});

test('file list pagination is capped and reports incomplete inventory', async () => {
  const result = await run({ eventName: 'workflow_dispatch', checkDiff: true,
    pr: { changed_files: 1100 },
    files: Array.from({ length: 1100 }, (_, i) => diffFile(`generated/${i}.js`)),
  });
  assert.ifError(result.error);
  assert.equal(result.requests, 1);
  assert.match(result.writes[0].body, /文件清单未完整获取/);
});
