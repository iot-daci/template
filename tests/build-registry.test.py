"""Exercise Maven publishing commands and reusable-workflow registry contracts.

Run: python3 tests/build-registry.test.py (requires PyYAML).
"""

import os
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def workflow(name):
    return yaml.safe_load((ROOT / '.github/workflows' / name).read_text())


def run_maven_step(script, **variables):
    # Execute the real workflow shell; replace only the Maven process boundary.
    result = subprocess.run(
        ['bash', '-e'],
        input='mvn() { printf "%s\\n" "$@"; }\n' + script,
        text=True,
        capture_output=True,
        check=True,
        env={**os.environ, 'SKIP_TESTS': 'true', 'UPDATE_SNAPSHOTS': 'true', 'MAVEN_REVISION': '', 'MAVEN_LIFECYCLE': 'package', **variables},
    )
    return result.stdout.splitlines()


class RegistryBuildTests(unittest.TestCase):
    def test_java_library_deploy_uses_current_repository(self):
        for name in ['java-lib.yml']:
            with self.subTest(workflow=name):
                steps = workflow(name)['jobs']['build']['steps']
                script = next(s['run'] for s in steps if s['name'] == 'Build maven and deploy')
                args = run_maven_step(
                    script,
                    MAVEN_LIFECYCLE='deploy',
                    MAVEN_MODULES='-pl platform-api -am',
                    MAVEN_REPOSITORY='example/platform',
                )
                self.assertNotIn('-ntp', args)
                self.assertIn('install', args)
                self.assertIn('org.apache.maven.plugins:maven-deploy-plugin:3.1.4:deploy', args)
                self.assertIn('-DaltDeploymentRepository=github::https://maven.pkg.github.com/example/platform', args)
                self.assertEqual(args[args.index('-pl'):args.index('-pl') + 3], ['-pl', 'platform-api', '-am'])
                self.assertIn('-U', args)

    def test_non_deploy_lifecycle_does_not_publish(self):
        for name in ['java-lib.yml']:
            steps = workflow(name)['jobs']['build']['steps']
            script = next(s['run'] for s in steps if s['name'] == 'Build maven and deploy')
            args = run_maven_step(script, MAVEN_LIFECYCLE='verify', MAVEN_MODULES='', MAVEN_REPOSITORY='example/platform')
            self.assertIn('-ntp', args)
            self.assertIn('verify', args)
            self.assertFalse(any('maven-deploy-plugin' in arg for arg in args))

    def test_java_snapshot_and_reactor_options_remain_compatible(self):
        script = next(s['run'] for s in workflow('java.yml')['jobs']['build']['steps'] if s['name'] == 'Build package')
        for projects in ['', 'mart-server/mart-starter']:
            for revision in ['', '1-SNAPSHOT']:
                for update in ['true', 'false']:
                    args = run_maven_step(script, MAVEN_PROJECTS=projects, MAVEN_REVISION=revision, UPDATE_SNAPSHOTS=update, SKIP_TESTS='true')
                    self.assertEqual(args.count('-U'), int(bool(revision) or update == 'true'))
                    self.assertEqual('-am' in args, bool(projects))
                    self.assertEqual('-Drevision=1-SNAPSHOT' in args, bool(revision))

    def test_application_lifecycle_and_test_switch(self):
        steps = workflow('java.yml')['jobs']['build']['steps']
        script = next(s['run'] for s in steps if s['name'] == 'Build package')
        for lifecycle in ['package', 'verify']:
            for skip in ['true', 'false']:
                args = run_maven_step(
                    script, MAVEN_LIFECYCLE=lifecycle, SKIP_TESTS=skip,
                    MAVEN_PROJECTS='', MAVEN_REVISION='', UPDATE_SNAPSHOTS='true',
                )
                self.assertIn(lifecycle, args)
                self.assertIn('-DskipTests=' + skip, args)
                self.assertIn('-Dmaven.test.skip=' + skip, args)

    def test_library_bootstrap_and_publish_share_revision_and_test_switch(self):
        steps = workflow('java-lib.yml')['jobs']['build']['steps']
        for name in ['Bootstrap BOM', 'Build maven and deploy']:
            script = next(s['run'] for s in steps if s['name'] == name)
            for revision in ['', '1-SNAPSHOT']:
                for skip in ['true', 'false']:
                    args = run_maven_step(
                        script, MAVEN_LIFECYCLE='deploy', MAVEN_MODULES='',
                        MAVEN_REPOSITORY='example/platform', MAVEN_REVISION=revision,
                        SKIP_TESTS=skip, UPDATE_SNAPSHOTS='false',
                    )
                    self.assertEqual('-Drevision=1-SNAPSHOT' in args, bool(revision))
                    self.assertIn('-DskipTests=' + skip, args)
                    self.assertIn('-Dmaven.test.skip=' + skip, args)
                    self.assertNotIn('-U', args)

    def test_java_auth_is_external_and_cache_excludes_settings(self):
        for name in ['java.yml', 'java-lib.yml']:
            with self.subTest(workflow=name):
                data = workflow(name)
                job = next(job for job in data['jobs'].values() if 'steps' in job)
                self.assertNotIn('container', job)
                self.assertIn('MAVEN_AUTH_TOKEN', job['env'])
                setup = next(s for s in job['steps'] if s.get('uses', '').startswith('actions/setup-java@'))
                self.assertEqual(setup['with']['server-id'], 'github')
                self.assertEqual(setup['with']['server-password'], 'MAVEN_AUTH_TOKEN')
                self.assertEqual(setup['with']['cache'], 'maven')
                self.assertEqual(setup['with']['java-version'], '${{ inputs.java_version }}')
                self.assertFalse(any(s.get('with', {}).get('path') in ['/root/.m2', '~/.m2'] for s in job['steps']))

    def test_node_uses_scoped_registry_and_public_package_manager_install(self):
        for name in ['js.yml', 'npm-publish.yml']:
            job = next(iter(workflow(name)['jobs'].values()))
            self.assertNotIn('container', job)
            setup = next(s for s in job['steps'] if s.get('uses', '').startswith('actions/setup-node@'))
            self.assertIn('scope', setup['with'])
            install = next(s for s in job['steps'] if s['name'] == 'Install pnpm')
            self.assertIn('--registry=https://registry.npmjs.org', install['run'])
            self.assertIn('NODE_AUTH_TOKEN', job['env'])


class CacheContractTests(unittest.TestCase):
    def test_js_cache_restored_before_install_and_matches_store(self):
        for name in ['js.yml', 'npm-publish.yml']:
            steps = next(iter(workflow(name)['jobs'].values()))['steps']
            cache_index = next(i for i, step in enumerate(steps) if step.get('uses', '').startswith('actions/cache@'))
            install_index = next(i for i, step in enumerate(steps) if step['name'] == 'Install pnpm')
            self.assertLess(cache_index, install_index)
            cache = steps[cache_index]['with']
            self.assertIn('~/.cache/pnpm', cache['path'])
            self.assertIn('runner.arch', cache['key'])
            self.assertIn('package.json', cache['key'])
            self.assertTrue(cache['restore-keys'].strip())
            script = steps[install_index]['run'].replace('${{ inputs.pnpm_version }}', '10.32.1')
            result = subprocess.run(
                ['bash', '-e'],
                input='npm() { :; }; pnpm() { printf "%s\\n" "$@"; }\n' + script,
                text=True, capture_output=True, check=True,
            )
            self.assertEqual(result.stdout.splitlines(), ['config', 'set', 'store-dir', os.path.expanduser('~/.cache/pnpm'), '--global'])

    def test_cpp_cache_can_save_new_compilation_results(self):
        job = workflow('cpp.yml')['jobs']['build']
        cache = next(s['with'] for s in job['steps'] if s.get('uses', '').startswith('actions/cache@'))
        self.assertIn('github.sha', cache['key'])
        self.assertNotIn('github.sha', cache['restore-keys'])
        self.assertEqual(job['env']['CCACHE_COMPILERCHECK'], 'content')
        self.assertEqual(job['env']['CMAKE_CXX_COMPILER_LAUNCHER'], 'ccache')

    def test_docker_keeps_legacy_cache_and_exports_intermediate_layers(self):
        action = yaml.safe_load((ROOT / '.github/actions/docker-build-push/action.yml').read_text())
        config = action['runs']['steps'][0]['with']
        self.assertEqual(len(config['cache-from'].strip().splitlines()), 4)
        self.assertIn('mode=max', config['cache-to'])
        self.assertIn("github.event_name != 'pull_request'", config['cache-to'])
        self.assertIn('type=inline', config['cache-to'])

    def test_review_cache_only_runs_when_cli_is_needed(self):
        jobs = workflow('claude-feature-doc-review.yml')['jobs'].values()
        steps = [step for job in jobs for step in job.get('steps', [])]
        for name in ['Resolve Claude CLI version', 'Cache Claude CLI downloads', 'Install Claude Code CLI']:
            step = next(s for s in steps if s.get('name') == name)
            self.assertEqual(step['if'], "steps.docs.outputs.has_changes == 'true'")


if __name__ == '__main__':
    unittest.main()
