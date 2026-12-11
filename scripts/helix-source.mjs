#!/usr/bin/env node
// Decides which helixscreen ref each documentation version is built from, for
// sync-docs.sh and for the generators that read app data (printers, themes,
// filament systems, release notes). Both read through here, so a local build
// shows the same release CI deploys rather than whatever the sibling working
// tree has checked out.
//
// A version's ref, first match wins:
//   1. its environment variable (HELIX_DOCS_REF for the current version,
//      HELIX_DOCS_REF_<slug> for the others); the value `worktree` means the
//      helixscreen working tree, uncommitted edits included
//   2. the newest local tag with its prefix (prerelease tags, which carry a
//      "-" suffix, only for a prerelease line)
//   3. its fallback ref, when the clone has it
//   4. the working tree for the current version; nothing for another, which
//      then keeps its committed content
//
// CLI: node scripts/helix-source.mjs ref <slug>   prints the ref, `worktree` or nothing
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOC_VERSIONS, refEnvVar } from '../src/data/doc-versions.mjs';

export const WORKTREE = 'worktree';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function defaultRepo(env = process.env) {
  return env.HELIX_REPO || join(ROOT, '..', 'helixscreen');
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 256 << 20,
  });
}

/** The commit a ref names, accepting a remote-only branch (a CI tag checkout has origin/main but no main). */
export function resolveCommit(repo, ref) {
  for (const name of [ref, `origin/${ref}`]) {
    try {
      return git(repo, ['rev-parse', '-q', '--verify', `${name}^{commit}`]).trim();
    } catch {
      // try the next spelling
    }
  }
  return null;
}

function newestLocalTag(repo, version) {
  let tags;
  try {
    tags = git(repo, ['-c', 'versionsort.suffix=-', 'tag', '-l', `${version.tagPrefix}*`, '--sort=-v:refname']);
  } catch {
    return null;
  }
  return tags.split('\n').find((t) => t && (version.prerelease || !t.includes('-'))) ?? null;
}

/** The ref a version is built from: a git ref, WORKTREE, or null to keep committed content. */
export function versionRef(slug, { versions = DOC_VERSIONS, env = process.env, repo = defaultRepo(env) } = {}) {
  const version = [versions.current, ...versions.others].find((v) => v.slug === slug);
  if (!version) throw new Error(`unknown docs version "${slug}"`);
  const pinned = env[refEnvVar(slug, versions)];
  if (pinned) return pinned;
  const tag = newestLocalTag(repo, version);
  if (tag) return tag;
  if (resolveCommit(repo, version.fallbackRef)) return version.fallbackRef;
  return version === versions.current ? WORKTREE : null;
}

/**
 * A directory holding `paths` as the current docs version has them. The
 * working tree is returned as is; a ref is extracted to a temp dir that is
 * removed when the process exits. A path the ref lacks is left out, so the
 * caller's read of it fails the way a missing file in the working tree does.
 */
export function currentSource(paths, opts = {}) {
  const env = opts.env ?? process.env;
  const repo = opts.repo ?? defaultRepo(env);
  const versions = opts.versions ?? DOC_VERSIONS;
  const ref = versionRef(versions.current.slug, { versions, env, repo });
  if (ref === WORKTREE) return { dir: repo, ref };
  const commit = resolveCommit(repo, ref);
  if (!commit) throw new Error(`ref '${ref}' not found in ${repo}`);
  const present = paths.filter((p) => git(repo, ['ls-tree', '--name-only', commit, '--', p]).trim() !== '');
  const dir = mkdtempSync(join(tmpdir(), 'helix-source-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  if (present.length > 0) {
    const tar = execFileSync('git', ['-C', repo, 'archive', commit, '--', ...present], { maxBuffer: 256 << 20 });
    mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
  }
  return { dir, ref };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const [cmd, slug] = process.argv.slice(2);
  if (cmd !== 'ref' || !slug) {
    console.error('usage: helix-source.mjs ref <slug>');
    process.exit(2);
  }
  console.log(versionRef(slug) ?? '');
}
