import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionRef, currentSource, WORKTREE } from '../scripts/helix-source.mjs';

const VERSIONS = {
  current: { slug: '1.1', tagPrefix: 'v1.1.', prerelease: false, fallbackRef: 'main' },
  others: [{ slug: '1.2', tagPrefix: 'v1.2.', prerelease: true, fallbackRef: 'main' }],
};

// A clone whose main has moved past the stable line: v1.1.1 is the newest
// stable tag, v1.1.2-beta.1 and v1.2.0-alpha.1 are prereleases after it, and the
// working tree carries an uncommitted edit on top.
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'helix-source-test-'));
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  const commit = (text, tag) => {
    writeFileSync(join(repo, 'systems.txt'), text);
    git('add', 'systems.txt');
    git('commit', '-q', '-m', text);
    if (tag) git('tag', tag);
  };
  commit('1.1.0', 'v1.1.0');
  commit('1.1.1', 'v1.1.1');
  commit('1.1.2 beta', 'v1.1.2-beta.1');
  commit('1.2 alpha', 'v1.2.0-alpha.1');
  writeFileSync(join(repo, 'systems.txt'), 'uncommitted');
  return repo;
}

test('the stable version reads its newest stable tag, not main or the working tree', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const { dir, ref } = currentSource(['systems.txt'], { repo, env: {}, versions: VERSIONS });
  assert.equal(ref, 'v1.1.1');
  assert.equal(readFileSync(join(dir, 'systems.txt'), 'utf8'), '1.1.1');
});

test('a prerelease line takes its newest prerelease tag', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(versionRef('1.2', { repo, env: {}, versions: VERSIONS }), 'v1.2.0-alpha.1');
});

test('the environment pins a ref, and worktree selects the working tree', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const pinned = currentSource(['systems.txt'], { repo, env: { HELIX_DOCS_REF: 'v1.1.0' }, versions: VERSIONS });
  assert.equal(readFileSync(join(pinned.dir, 'systems.txt'), 'utf8'), '1.1.0');
  const live = currentSource(['systems.txt'], { repo, env: { HELIX_DOCS_REF: WORKTREE }, versions: VERSIONS });
  assert.equal(readFileSync(join(live.dir, 'systems.txt'), 'utf8'), 'uncommitted');
});

test('without a tag or a git clone the current version reads the directory and another keeps its committed content', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'helix-source-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(versionRef('1.1', { repo, env: {}, versions: VERSIONS }), WORKTREE);
  assert.equal(versionRef('1.2', { repo, env: {}, versions: VERSIONS }), null);
});

test('a path the ref does not have is left out rather than failing the others', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const { dir } = currentSource(['systems.txt', 'android/whatsnew'], { repo, env: {}, versions: VERSIONS });
  assert.ok(existsSync(join(dir, 'systems.txt')));
  assert.ok(!existsSync(join(dir, 'android')));
});
