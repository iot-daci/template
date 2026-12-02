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
  let reads = 0;
  let requests = 0;
  const github = {
    rest: {
      pulls: {
        get: async params => {
          if (params.mediaType?.format === 'diff') {
            return { data: options.diff ?? 'diff --git a/card b/card\n+anonymous' };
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
      env: { PR_NUMBER: options.number || '12', PRODUCT_NAME: 'VCard', CLAUDE_MODEL: 'test-model' },
    });
    return { writes, requests };
  } catch (error) {
    return { writes, requests, error };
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
  'empty response': { notes: '' }, 'oversized diff': { diff: 'a'.repeat(300001) },
  'invalid PR number': { number: 'abc' }, 'empty diff': { diff: '' },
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
