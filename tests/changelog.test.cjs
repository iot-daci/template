// 验证 /changelog 仅按 diff 维护评论，绝不改写开发者正文或分析 commitlog。
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const workflow = readFileSync(path.join(__dirname, '../.github/workflows/claude-pr-changelog.yml'), 'utf8');
const script = workflow.split('          script: |\n')[1].split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'fetch', 'process', script);
const file = (filename = 'api/Card.java', patch = '@@ -1 +1 @@\n-required\n+optional') => ({ filename, patch, status: 'modified' });

async function run(options = {}) {
  const pr = {
    head: { sha: 'head' }, base: { sha: 'base' }, title: 'PR', state: 'open', merged: false,
    body: '## Changelog\n- 开卡调整\n## Test plan\n- 保留', changed_files: 1, ...options.pr,
  };
  const writes = [];
  const sources = [];
  const pages = [];
  let reads = 0;
  let calls = 0;
  const github = { rest: {
    repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: options.permission || 'write' } }) },
    pulls: {
      get: async () => ({ data: reads++ === 0 ? pr : { ...pr, ...options.latest } }),
      listFiles: async ({ page }) => {
        pages.push(page);
        if (options.filesError) {
          throw new Error('GitHub unavailable');
        }
        return { data: (options.files || [file()]).slice((page - 1) * 100, page * 100) };
      },
      update: async () => { throw new Error('MUST NEVER UPDATE PR BODY'); },
      listCommits: async () => { throw new Error('MUST NEVER READ COMMITLOG'); },
    },
    issues: {
      listComments: 'listComments',
      createComment: async value => writes.push({ kind: 'create', ...value }),
      updateComment: async value => writes.push({ kind: 'update', ...value }),
    },
  }, paginate: async method => {
    assert.equal(method, 'listComments');
    return options.comments || [];
  } };
  const context = {
    repo: { owner: 'org', repo: 'repo' }, eventName: 'issue_comment', serverUrl: 'https://github.com', runId: 1,
    payload: { action: 'created', issue: { number: 12, pull_request: {} },
      comment: { body: '/changelog', user: { login: 'developer', type: 'User' } }, ...options.event },
  };
  const fetch = async (url, request) => {
    calls++;
    sources.push(JSON.parse(JSON.parse(request.body).messages[0].content));
    if (options.failCall === calls || options.apiError) {
      throw new Error('Model unavailable');
    }
    return { ok: true, json: async () => ({
      stop_reason: options.stopReason || 'end_turn',
      content: [{ type: 'text', text: options.text ?? '### 改动概览\n- api/Card.java：取消必填校验。\n### 业务影响\n- 适用范围待确认。' }],
    }) };
  };
  try {
    await execute(github, context, { info() {} }, fetch, { env: { CLAUDE_MODEL: 'test' } });
    return { writes, sources, pages };
  } catch (error) {
    return { writes, sources, pages, error };
  }
}

test('creates diff based comment without changing PR body', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.equal(result.writes.length, 1);
  assert.equal(result.writes[0].kind, 'create');
  assert.match(result.writes[0].body, /^<!-- claude-pr-changelog -->/);
  assert.match(result.writes[0].body, /## Changelog · \[PR #12\]/);
  assert.equal(result.sources[0].changelog, '- 开卡调整');
  assert.equal(result.sources[0].fragments[0].patch, file().patch);
});

test('updates only own marked comment; leaves old business notes and human comments untouched', async () => {
  const result = await run({ comments: [
    { id: 1, body: '<!-- claude-pr-changelog -->', user: { type: 'User', login: 'developer' } },
    { id: 2, body: '<!-- claude-business-notes -->', user: { type: 'Bot', login: 'github-actions[bot]' } },
    { id: 3, body: '<!-- claude-pr-changelog -->', user: { type: 'Bot', login: 'github-actions[bot]' } },
  ] });
  assert.ifError(result.error);
  assert.equal(result.writes[0].kind, 'update');
  assert.equal(result.writes[0].comment_id, 3);
});

for (const body of [null, '', '## Test plan\n- 测试', '## Changelog\n-']) {
  test(`diff analysis works without developer changelog: ${JSON.stringify(body)}`, async () => {
    const result = await run({ pr: { body } });
    assert.ifError(result.error);
    assert.equal(result.writes.length, 1);
  });
}

for (const permission of ['read', 'triage', 'none']) {
  test(`rejects ${permission} before loading diff`, async () => {
    const result = await run({ permission });
    assert.ok(result.error);
    assert.deepEqual(result.pages, []);
    assert.deepEqual(result.writes, []);
  });
}

for (const event of [
  { action: 'edited' }, { issue: { number: 1 } },
  { comment: { body: '/changelog malicious', user: { type: 'User' } } },
  { comment: { body: '/changelog', user: { type: 'Bot' } } },
]) {
  test(`ignores invalid command ${JSON.stringify(event)}`, async () => {
    const result = await run({ event });
    assert.ifError(result.error);
    assert.deepEqual(result.pages, []);
    assert.deepEqual(result.writes, []);
  });
}

for (const options of [
  { filesError: true }, { apiError: true }, { stopReason: 'max_tokens' }, { text: '' },
  { files: [{ filename: 'binary.png' }] },
]) {
  test(`retains previous comment when no analysis succeeds: ${JSON.stringify(options)}`, async () => {
    const result = await run(options);
    assert.ok(result.error);
    assert.deepEqual(result.writes, []);
  });
}

test('large diff uses four batches at most and reports unreviewed fragments', async () => {
  const result = await run({ files: [file('api/large.java', '中文😀'.repeat(50000))] });
  assert.ifError(result.error);
  assert.equal(result.sources.length, 5);
  assert.ok(result.sources.slice(0, 4).every(source =>
    Buffer.byteLength(JSON.stringify(source.fragments), 'utf8') < 31000));
  assert.match(result.writes[0].body, /部分核对/);
  assert.match(result.writes[0].body, /超出预算/);
});

test('partial batch failure preserves successful evidence and identifies missing scope', async () => {
  const result = await run({ files: [file('api/large.java', 'x'.repeat(40000))], failCall: 1 });
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /部分核对/);
  assert.match(result.writes[0].body, /核对失败/);
});

test('summary failure preserves batch results', async () => {
  const result = await run({ files: [file('api/large.java', 'x'.repeat(40000))], failCall: 3 });
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /汇总未完成/);
});

test('filters artifacts and reports missing patches', async () => {
  const result = await run({ files: [file(), file('pnpm-lock.yaml'), { filename: 'binary.png' }] });
  assert.ifError(result.error);
  assert.equal(result.sources[0].fragments.length, 1);
  assert.match(result.writes[0].body, /pnpm-lock.yaml/);
  assert.match(result.writes[0].body, /binary.png/);
});

test('caps file inventory and discloses missing files', async () => {
  const result = await run({ pr: { changed_files: 1100 }, files: [file(),
    ...Array.from({ length: 1099 }, (_, i) => file(`generated/${i}.js`)),
  ] });
  assert.ifError(result.error);
  assert.equal(result.pages.length, 10);
  assert.match(result.writes[0].body, /文件清单未完整获取/);
});

for (const latest of [{ body: 'edited' }, { head: { sha: 'new' } }, { state: 'closed' }]) {
  test(`does not publish stale result ${JSON.stringify(latest)}`, async () => {
    const result = await run({ latest });
    assert.ifError(result.error);
    assert.deepEqual(result.writes, []);
  });
}

for (const pr of [{ draft: true }, { state: 'closed', merged: false }, { state: 'closed', merged: true }]) {
  test(`supports requested PR state ${JSON.stringify(pr)}`, async () => {
    const result = await run({ pr });
    assert.ifError(result.error);
    assert.equal(result.writes.length, 1);
  });
}

test('removes generated hidden markers and neutralizes mentions', async () => {
  const result = await run({ text: '变化 <!-- injected --> @team' });
  assert.ifError(result.error);
  assert.doesNotMatch(result.writes[0].body, /injected|@team/);
});


test('labels PR diff separately from head/base snapshot and omits PR status', async () => {
  const result = await run({ pr: { head: { sha: '1234567890' }, base: { sha: 'abcdef0123' } } });
  assert.ifError(result.error);
  const body = result.writes[0].body;
  assert.match(body, /分析对象：\[PR #12 的文件变更\]\(https:\/\/github.com\/org\/repo\/pull\/12\/files\)/);
  assert.ok(body.includes('生成时版本：head [1234567](https://github.com/org/repo/commit/1234567890)'));
  assert.ok(body.includes('base [abcdef0](https://github.com/org/repo/commit/abcdef0123)'));
  assert.doesNotMatch(body, /PR 状态：|生成依据：提交/);
});

test('coverage counts only distinct files in successful batches', async () => {
  const result = await run({ pr: { changed_files: 3 }, files: [
    file('api/large.java', 'x'.repeat(40000)), file('pnpm-lock.yaml'), { filename: 'binary.png' },
  ], failCall: 1 });
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /PR 共 3 个变更文件；获取 3 个文件；实际分析涉及 1 个文件/);
  assert.match(result.writes[0].body, /涉及文件不代表该文件全部片段已覆盖/);
});
