// Exercise the actual publisher with fake APIs; never execute files from the PR/artifact.
const { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const yaml = readFileSync(path.join(__dirname, '../.github/workflows/claude-pr-review.yml'), 'utf8');
const raw = yaml.split('      - name: Validate coverage and publish for unchanged PR')[1].split('          script: |\n')[1];
const script = raw.split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'process', 'require', script);
const finding = { severity: 'Important', file: 'src/Payment.java', line: 12, title: '重复扣款',
  trigger: '重试请求', impact: '重复扣款', evidence: '缺少幂等检查' };
async function run(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'review-test-'));
  mkdirSync(path.join(root, 'reports'));
  const manifest = { head: 'head', base: 'base', files: ['src/Payment.java'],
    batches: [{ id: 'batch-1', units: ['u1'], files: ['src/Payment.java'] }],
    changed_lines: { 'src/Payment.java': [12] }, excluded: [], ...options.manifest };
  const encoded = JSON.stringify(manifest);
  writeFileSync(path.join(root, 'manifest.json'), encoded);
  if (!options.noBatch) {
    writeFileSync(path.join(root, 'reports/batch-1.json'), options.rawReport || JSON.stringify({
      batch_id: 'batch-1', reviewed_units: ['u1'], findings: [], ...options.report,
    }));
  }
  if (!options.noCross) {
    writeFileSync(path.join(root, 'reports/cross-module.json'), JSON.stringify({
      reviewed_batches: ['batch-1'], findings: [], ...options.cross,
    }));
  }
  const writes = [];
  const failures = [];
  let reads = 0;
  const github = { rest: {
    pulls: {
      get: async () => ({ data: { state: 'open', head: { sha: 'head' }, base: { sha: 'base' },
        ...(reads++ === 0 ? options.latest : options.later || options.latest) } }),
      createReview: async args => {
        if (options.inlineError) {
          throw new Error('Invalid diff position');
        }
        writes.push({ kind: 'inline', ...args });
      },
    },
    issues: {
      listComments: 'comments',
      updateComment: async args => writes.push({ kind: 'update', ...args }),
      createComment: async args => writes.push({ kind: 'create', ...args }),
    },
  }, paginate: async () => options.comments || [] };
  try {
    await execute(github, { repo: { owner: 'org', repo: 'repo' }, serverUrl: 'https://github.com', runId: 1 },
      { notice() {}, warning() {}, setFailed: message => failures.push(message) },
      { env: { PR_NUMBER: '12', REVIEW_ROOT: root, BASE_SHA: 'base', HEAD_SHA: 'head',
        MANIFEST_HASH: options.badHash ? 'bad' : crypto.createHash('sha256').update(encoded).digest('hex'),
        REVIEW_OUTCOME: options.outcome || 'success', POST_INLINE: String(options.inline || false) } }, require);
    return { writes, failures };
  } catch (error) {
    return { writes, failures, error };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('publishes completed review only with batch and integration reports', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.deepEqual(result.failures, []);
  assert.match(result.writes[0].body, /未发现 Important/);
});
for (const options of [
  { noBatch: true }, { noCross: true }, { report: { reviewed_units: [] } },
  { report: { reviewed_units: ['invented'] } }, { rawReport: 'invalid' },
  { manifest: { excluded: [{ file: 'huge.java', reason: '超出预算' }] } },
  { outcome: 'failure' }, { report: { findings: [{ ...finding, file: 'unrelated.java' }] } },
]) {
  test(`incomplete review never passes: ${JSON.stringify(options)}`, async () => {
    const result = await run(options);
    assert.ifError(result.error);
    assert.equal(result.failures.length, 1);
    assert.match(result.writes[0].body, /审查未完成/);
    assert.doesNotMatch(result.writes[0].body, /未发现 Important/);
  });
}
for (const latest of [{ head: { sha: 'new' } }, { base: { sha: 'new' } }, { state: 'closed' }]) {
  test(`rejects stale snapshot ${JSON.stringify(latest)}`, async () => {
    const result = await run({ latest, inline: true, report: { findings: [finding] } });
    assert.ifError(result.error);
    assert.deepEqual(result.writes, []);
  });
}

test('rechecks snapshot after paginating comments', async () => {
  const result = await run({ later: { head: { sha: 'new' } } });
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
});

test('rejects altered manifest before publishing', async () => {
  const result = await run({ badHash: true });
  assert.ok(result.error);
  assert.deepEqual(result.writes, []);
});

test('updates only its own marked bot comment', async () => {
  const result = await run({ comments: [
    { id: 1, body: '<!-- claude-pr-review -->', user: { type: 'User', login: 'human' } },
    { id: 2, body: '<!-- claude-pr-review -->', user: { type: 'Bot', login: 'github-actions[bot]' } },
  ] });
  assert.equal(result.writes[0].comment_id, 2);
});

test('deduplicates evidence and posts inline only at fixed head added lines', async () => {
  const result = await run({ inline: true, report: { findings: [finding, { ...finding, line: 99 }] },
    cross: { findings: [finding] } });
  assert.ifError(result.error);
  assert.match(result.writes[0].body, /Important: 2/);
  assert.equal(result.writes[1].commit_id, 'head');
  assert.equal(result.writes[1].comments.length, 1);
  assert.equal(result.writes[1].comments[0].line, 12);
});

test('inline API failure retains summary evidence', async () => {
  const result = await run({ inline: true, inlineError: true, report: { findings: [finding] } });
  assert.ifError(result.error);
  assert.equal(result.writes.length, 1);
  assert.match(result.writes[0].body, /重复扣款/);
});
