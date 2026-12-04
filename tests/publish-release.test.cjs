// Verify exact build-to-PR association, graceful AI fallback and versioned sticky comments.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const yaml = readFileSync(path.join(__dirname, '../.github/workflows/publish-release.yml'), 'utf8');
const script = yaml.split('          script: |\n')[1].split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'fetch', 'process', script);
async function run(options = {}) {
  const pr = { number: 12, title: 'feat(card): 支持预算', merged: true, merged_at: 'date',
    merge_commit_sha: 'build', base: { ref: 'main' }, head: { sha: 'head' }, html_url: 'https://github.com/org/repo/pull/12',
    body: '## Changelog\n- 支持共享预算\n<!-- AI-SUMMARY-START -->\n' +
      '生成时版本：[head](https://github.com/org/repo/commit/head)\n部分核对\n<!-- AI-SUMMARY-END -->', ...options.pr };
  const writes = [];
  const inputs = [];
  const summaries = [];
  const github = { rest: {
    repos: { listPullRequestsAssociatedWithCommit: 'associated' },
    pulls: { get: async () => ({ data: pr }) },
    users: { getAuthenticated: async () => ({ data: { id: 1 } }) },
    issues: { listComments: 'comments',
      createComment: async value => writes.push({ kind: 'create', ...value }),
      updateComment: async value => writes.push({ kind: 'update', ...value }),
    },
  }, paginate: async method => method === 'associated' ? options.associated || [pr] : options.comments || [] };
  const core = { warning() {}, summary: { addRaw(text) { summaries.push(text); return this; }, async write() {} } };
  try {
    await execute(github, { repo: { owner: 'org', repo: 'repo' }, serverUrl: 'https://github.com', runId: 7 }, core,
      async (url, request) => {
        inputs.push(JSON.parse(JSON.parse(request.body).messages[0].content));
        if (options.fail) { throw new Error('API down'); }
        return { ok: true, json: async () => ({ stop_reason: options.stopReason || 'end_turn',
          content: [{ type: 'text', text: '新增共享预算支持' }] }) };
      }, { env: { COMMIT_SHA: 'build', SERVICE_NAME: 'server', IMAGE_VERSION: options.version || 'v1',
        REGISTRY_IMAGE: 'ghcr.io/org/server', TARGET_BRANCH: 'main', CLAUDE_MODEL: 'test',
        ANTHROPIC_API_KEY: options.noKey ? '' : 'test-key' } });
    return { writes, inputs, summaries };
  } catch (error) { return { writes, inputs, summaries, error }; }
}

test('publishes combined image and PR-level release notes', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /ghcr.io\/org\/server:v1/);
  assert.match(result.writes[0].body, /新增共享预算支持/);
  assert.match(result.writes[0].body, /不代表已部署或已上线/);
  assert.equal(result.inputs[0].changelog, '- 支持共享预算');
  assert.match(result.inputs[0].ai_summary, /部分核对/);
});
for (const options of [{ noKey: true }, { fail: true }, { stopReason: 'max_tokens' }]) {
  test(`fallback preserves image and human notes: ${JSON.stringify(options)}`, async () => {
    const result = await run(options);
    assert.ifError(result.error);
    assert.match(result.writes[0].body, /人工 Changelog/);
    assert.match(result.writes[0].body, /ghcr.io\/org\/server:v1/);
  });
}
for (const associated of [[], [{ merged_at: 'date', merge_commit_sha: 'other', base: { ref: 'main' } }],
  Array.from({ length: 2 }, () => ({ merged_at: 'date', merge_commit_sha: 'build', base: { ref: 'main' } })),
]) {
  test(`ambiguous or unmatched PR produces only build summary ${JSON.stringify(associated)}`, async () => {
    const result = await run({ associated });
    assert.ifError(result.error);
    assert.equal(result.writes.length, 0);
    assert.equal(result.inputs.length, 0);
    assert.equal(result.summaries.length, 1);
  });
}

test('stale AI summary is excluded', async () => {
  const result = await run({ pr: { head: { sha: 'new-head' } } });
  assert.ifError(result.error);
  assert.equal(result.inputs[0].ai_summary, null);
});

test('updates only own comment for this image version', async () => {
  const comments = [
    { id: 10, user: { id: 2 }, body: '<!-- djn-image-release:server:v1 -->' },
    { id: 11, user: { id: 1 }, body: '<!-- djn-image-release:server:v0 -->' },
    { id: 12, user: { id: 1 }, body: '<!-- djn-image-release:server:v1 -->' },
  ];
  const result = await run({ comments });
  assert.ifError(result.error);
  assert.equal(result.writes[0].comment_id, 12);
  const next = await run({ comments, version: 'v2' });
  assert.equal(next.writes[0].kind, 'create');
});

test('missing changelog does not invent release notes from AI summary', async () => {
  const result = await run({ pr: { body: '<!-- AI-SUMMARY-START -->AI only<!-- AI-SUMMARY-END -->' } });
  assert.ifError(result.error);
  assert.equal(result.inputs.length, 0);
  assert.match(result.writes[0].body, /缺少人工 Changelog/);
});
