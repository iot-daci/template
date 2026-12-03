// Run the trusted authorization/freeze step, including spoofed commenter and cross-PR inputs.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const text = readFileSync(path.join(__dirname, '../.github/workflows/claude-pr-review.yml'), 'utf8');
const script = text.split('          script: |\n')[1].split('\n  review:')[0]
  .split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('github', 'context', 'core', 'process', script);
async function run(options = {}) {
  const outputs = {};
  const event = { action: 'created', issue: { number: 12, pull_request: {} },
    comment: { body: '/review', user: { type: 'User', login: 'user' } }, ...options.event };
  const github = { rest: {
    repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: options.permission || 'write' } }) },
    pulls: { get: async () => ({ data: {
      state: 'open', head: { sha: 'head', repo: { full_name: 'org/repo' } }, base: { sha: 'base' }, ...options.pr,
    } }) },
  } };
  try {
    await execute(github, { repo: { owner: 'org', repo: 'repo' }, eventName: 'issue_comment', payload: event },
      { setOutput: (key, value) => { outputs[key] = value; } }, { env: { PR_NUMBER: '12' } });
    return { outputs };
  } catch (error) {
    return { outputs, error };
  }
}

test('freezes authorized same-repository head and base', async () => {
  const result = await run();
  assert.ifError(result.error);
  assert.deepEqual(result.outputs, { head: 'head', base: 'base' });
});
for (const options of [
  { permission: 'read' }, { permission: 'triage' }, { event: { action: 'edited' } },
  { event: { issue: { number: 99, pull_request: {} } } }, { event: { issue: { number: 12 } } },
  { event: { comment: { body: '/reviewer', user: { type: 'User' } } } },
  { event: { comment: { body: '/review', user: { type: 'Bot' } } } },
  { pr: { state: 'closed' } }, { pr: { head: { sha: 'fork', repo: { full_name: 'other/repo' } } } },
]) {
  test(`rejects unauthorized review ${JSON.stringify(options)}`, async () => {
    const result = await run(options);
    assert.ok(result.error);
    assert.deepEqual(result.outputs, {});
  });
}
