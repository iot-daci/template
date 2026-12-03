"""Exercise the actual inline diff preparation with temporary Git repositories."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/claude-pr-review.yml'
text = WORKFLOW.read_text()
source = text.split('        shell: python\n        run: |\n')[1].split('\n      - name:')[0]
source = '\n'.join(line[10:] for line in source.splitlines())
namespace = {'__name__': 'tested_prepare'}
exec(compile(source, str(WORKFLOW), 'exec'), namespace)
prepare = namespace['prepare']


class ReviewPreparationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name) / 'repo'
        self.repo.mkdir()
        self.previous = Path.cwd()
        os.chdir(self.repo)
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'Test')
        self.write('REVIEW.md', 'trusted base rules\n')
        self.write('src/payment.java', 'old\n')
        self.base = self.commit()

    def tearDown(self):
        os.chdir(self.previous)
        self.temp.cleanup()

    def git(self, *args):
        return subprocess.check_output(['git', *args]).decode().strip()

    def write(self, name, content):
        path = Path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def commit(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'test')
        return self.git('rev-parse', 'HEAD')

    def build(self, head, **kwargs):
        root = Path(self.temp.name) / 'review'
        digest = prepare(root, self.base, head, **kwargs)
        encoded = (root / 'manifest.json').read_bytes()
        self.assertEqual(digest, hashlib.sha256(encoded).hexdigest())
        return root, json.loads(encoded)

    def test_fixed_snapshot_and_base_rules(self):
        self.write('REVIEW.md', 'untrusted new rules\n')
        self.write('src/payment.java', 'new\n')
        head = self.commit()
        self.write('src/payment.java', 'later uncommitted content\n')
        root, manifest = self.build(head)
        self.assertEqual((root / 'REVIEW.md').read_text(), 'trusted base rules\n')
        self.assertEqual(manifest['head'], head)
        patches = ''.join(path.read_text() for path in root.glob('batch-*.json'))
        self.assertNotIn('later uncommitted', patches)
        self.assertEqual(manifest['changed_lines']['src/payment.java'], [1])

    def test_large_file_splits_with_budget_and_exclusions(self):
        self.write('src/large.java', '变化😀' * 100000)
        root, manifest = self.build(self.commit(), max_batches=2)
        self.assertEqual(len(manifest['batches']), 2)
        self.assertTrue(manifest['excluded'])
        for path in root.glob('batch-*.json'):
            self.assertLessEqual(len(path.read_bytes()), 40000)
        self.assertTrue(all('超出批次预算' in item['reason'] for item in manifest['excluded']))

    def test_modules_have_separate_batches(self):
        self.write('server/pay/biz/Payment.java', 'pay\n')
        self.write('server/card/biz/Card.java', 'card\n')
        root, manifest = self.build(self.commit())
        self.assertEqual(len(manifest['batches']), 2)
        for batch in manifest['batches']:
            units = json.loads((root / f"{batch['id']}.json").read_text())
            self.assertEqual(len({unit['module'] for unit in units}), 1)

    def test_deleted_files_and_binary_are_not_silently_lost(self):
        Path('src/payment.java').unlink()
        Path('binary.dat').write_bytes(b'\x00\x01\x02')
        root, manifest = self.build(self.commit())
        self.assertEqual(manifest['excluded'][0]['file'], 'binary.dat')
        self.assertIn('src/payment.java', manifest['changed_lines'])
        self.assertEqual(manifest['changed_lines']['src/payment.java'], [])

    def test_rename_retains_deleted_and_added_paths(self):
        self.git('mv', 'src/payment.java', 'src/renamed.java')
        root, manifest = self.build(self.commit())
        self.assertIn('src/payment.java', manifest['files'])
        self.assertIn('src/renamed.java', manifest['files'])
        self.assertEqual(manifest['changed_lines']['src/renamed.java'], [1])

    def test_missing_base_rules_fails_even_if_pr_adds_rules(self):
        Path('REVIEW.md').unlink()
        self.base = self.commit()
        self.write('REVIEW.md', 'new rules')
        head = self.commit()
        with self.assertRaisesRegex(ValueError, 'missing REVIEW.md'):
            self.build(head)


if __name__ == '__main__':
    unittest.main()
