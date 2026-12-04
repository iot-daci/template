"""Exercise the actual validation script during Summary migration."""
import os
from pathlib import Path
import subprocess
import unittest

source = (Path(__file__).resolve().parents[1] / '.github/actions/validate-pr/action.yml').read_text()
script = source.split("        python3 <<'PY'\n")[1].rsplit('        PY', 1)[0]
script = '\n'.join(line[8:] for line in script.splitlines())


class SummaryValidationTest(unittest.TestCase):
    def check(self, body, valid):
        env = {**os.environ, 'TITLE': 'feat(card): update card', 'BODY': body, 'DRAFT': 'false'}
        env.pop('GITHUB_STEP_SUMMARY', None)
        result = subprocess.run(['python3', '-c', script], env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, valid, result.stdout + result.stderr)

    def test_summary_content(self):
        self.check('## Summary\n<!-- AI-SUMMARY-START -->\n- 实际变化\n<!-- AI-SUMMARY-END -->', False)

    def test_empty_markers_do_not_pass(self):
        self.check('## Summary\n<!-- AI-SUMMARY-START -->\n<!-- 请生成 -->\n<!-- AI-SUMMARY-END -->', False)

    def test_legacy_changelog(self):
        self.check('## Changelog\n- 实际变化', True)

    def test_placeholder(self):
        self.check('## Summary\n-\n## Test plan\n- tested', False)

    def test_ai_cannot_satisfy_empty_human_changelog(self):
        self.check('## Changelog\n-\n<!-- AI-SUMMARY-START -->\n## Changelog\n- AI changes\n<!-- AI-SUMMARY-END -->', False)

    def test_human_changelog_with_ai_summary(self):
        self.check('## Changelog\n- 无对外变更\n<!-- AI-SUMMARY-START -->\n## AI 变更摘要\n- AI changes\n<!-- AI-SUMMARY-END -->', True)


if __name__ == '__main__':
    unittest.main()
