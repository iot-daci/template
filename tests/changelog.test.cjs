// 执行 workflow 的实际脚本，验证鉴权、完整提交记录和正文更新边界。
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const yaml = readFileSync(path.join(__dirname, '../.github/workflows/claude-pr-changelog.yml'), 'utf8');
const script = yaml.split('          script: |\n')[1].split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'fetch', 'process', script);

async function run(options = {}) {
  const pr = {
    head: { sha: 'head' }, base: { sha: 'base' }, title: 'PR', state: 'open', merged: false, commits: 2,
    body: 'Introduction\n\n## Changelog\n\n- old\n\n## Test plan\n\n- keep', ...options.pr,
  };
  const commits = options.commits || [
    { sha: 'first', commit: { message: 'feat(card): 支持匿名卡\n\n无需持卡人' } },
    { sha: 'head', commit: { message: 'test(card): 测试匿名卡' } },
  ];
  const writes = [];
  const sources = [];
  let reads = 0;
  let listed = false;
  const github = { rest: {
    repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: options.permission || 'write' } }) },
    pulls: {
      get: async () => ({ data: reads++ === 0 ? pr : { ...pr, ...options.latest } }),
      listCommits: 'listCommits',
      update: async value => writes.push(value),
    },
  }, paginate: async () => {
    listed = true;
    return commits;
  } };
  const context = {
    repo: { owner: 'org', repo: 'repo' }, eventName: 'issue_comment',
    payload: { action: 'created', issue: { number: 12, pull_request: {} },
      comment: { body: '/changelog', user: { login: 'developer', type: 'User' } }, ...options.event },
  };
  const fetch = async (url, request) => {
    sources.push(JSON.parse(JSON.parse(request.body).messages[0].content));
    return { ok: !options.apiError, status: 503, json: async () => ({
      stop_reason: options.stopReason || 'end_turn',
      content: [{ type: 'text', text: options.raw ?? JSON.stringify(options.output || {
        items: ['BB 卡支持匿名开卡，无需关联持卡人。'], uncertainties: ['确认存量影响。'],
      }) }],
    }) };
  };
  const core = { info() {}, summary: { addRaw() { return this; }, async write() {} } };
  try {
    await execute(github, context, core, fetch, { env: { CLAUDE_MODEL: 'test' } });
    return { writes, sources, listed };
  } catch (error) {
    return { writes, sources, listed, error };
  }
}

test('replaces only Changelog and uses full commit messages', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.equal(result.writes.length, 1);
  assert.match(result.writes[0].body, /^Introduction\n\n## Changelog\n/);
  assert.ok(result.writes[0].body.endsWith('## Test plan\n\n- keep'));
  assert.doesNotMatch(result.writes[0].body, /- old/);
  assert.match(result.writes[0].body, /待确认：确认存量影响/);
  assert.equal(result.sources[0].commits[0].message, 'feat(card): 支持匿名卡\n\n无需持卡人');
});

test('appends missing section without modifying existing text', async () => {
  const result = await run({ pr: { body: 'Original\n## Test plan\n- done' } });
  assert.ifError(result.error);
  assert.ok(result.writes[0].body.startsWith('Original\n## Test plan\n- done\n\n## Changelog'));
});

test('ignores example headings in comments and fenced code', async () => {
  const prefix = '<!--\n## Changelog\n-->\n```md\n## Changelog\n```\n';
  const result = await run({ pr: { body: prefix + '## Changelog\n- old\n### Detail\nold\n## Tests\nkeep' } });
  assert.ifError(result.error);
  assert.ok(result.writes[0].body.startsWith(prefix));
  assert.ok(result.writes[0].body.endsWith('## Tests\nkeep'));
  assert.doesNotMatch(result.writes[0].body, /### Detail/);
});

for (const permission of ['read', 'triage', 'none']) {
  test(`rejects ${permission} before reading commits or calling model`, async () => {
    const result = await run({ permission });
    assert.ok(result.error);
    assert.equal(result.listed, false);
    assert.equal(result.sources.length, 0);
    assert.deepEqual(result.writes, []);
  });
}

for (const event of [
  { action: 'edited' }, { issue: { number: 1 } },
  { comment: { body: '/changelog malicious', user: { type: 'User' } } },
  { comment: { body: '/changelog', user: { type: 'Bot' } } },
]) {
  test(`ignores invalid event ${JSON.stringify(event)}`, async () => {
    const result = await run({ event });
    assert.ifError(result.error);
    assert.equal(result.listed, false);
    assert.deepEqual(result.writes, []);
  });
}

for (const [name, options] of Object.entries({
  'partial commits': { pr: { commits: 3 } },
  'over API limit': { pr: { commits: 251 } },
  'stale head': { pr: { head: { sha: 'new' } } },
  'duplicate sections': { pr: { body: '## Changelog\n- one\n## Changelog\n- two' } },
  'API error': { apiError: true }, 'truncation': { stopReason: 'max_tokens' },
  'invalid JSON': { raw: 'not JSON' }, 'empty response': { output: { items: [], uncertainties: [] } },
  'heading injection': { output: { items: ['text\n## Injected'], uncertainties: [] } },
  'HTML injection': { output: { items: ['<!-- injection -->'], uncertainties: [] } },
  'concurrent body edit': { latest: { body: 'edited' } },
  'concurrent commit': { latest: { head: { sha: 'updated' } } },
})) {
  test(`preserves original PR on ${name}`, async () => {
    const result = await run(options);
    assert.ok(result.error);
    assert.deepEqual(result.writes, []);
  });
}

test('batches long commit messages then merges intermediate summaries', async () => {
  const result = await run({ commits: [
    { sha: 'first', commit: { message: 'a'.repeat(20000) } },
    { sha: 'head', commit: { message: 'b'.repeat(20000) } },
  ] });
  assert.ifError(result.error);
  assert.equal(result.sources.length, 3);
  assert.equal(result.sources[2].summaries.length, 2);
  assert.equal(result.writes.length, 1);
});

test('accepts closed merged PR and neutralizes mentions', async () => {
  const result = await run({ pr: { state: 'closed', merged: true },
    output: { items: ['通知 @team'], uncertainties: [] },
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.writes[0].body, /@team/);
});


for (const fence of ['```json', '```JSON', '```']) {
  test(`accepts valid JSON wrapped in ${fence}`, async () => {
    const raw = `  \n${fence}\n${JSON.stringify({ items: ['卡片功能调整'], uncertainties: [] })}\n\x60\x60\x60\n `;
    const result = await run({ raw });
    assert.ifError(result.error);
    assert.match(result.writes[0].body, /卡片功能调整/);
  });
}

for (const raw of [
  '```json\n{"items":["变更"],"uncertainties":[]}\n```\n额外解释',
  '```json\n{"items":["secret"],}\n```',
  'null', '[]',
]) {
  test(`rejects invalid or ambiguous model output: ${JSON.stringify(raw)}`, async () => {
    const result = await run({ raw });
    assert.ok(result.error);
    assert.deepEqual(result.writes, []);
    assert.doesNotMatch(result.error.message, /secret/);
  });
}
