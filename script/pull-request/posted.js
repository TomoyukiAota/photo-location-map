import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

// The record of the comments and reviews that comment.js posted on a pull request, which wait-for-merge.js does not take
// for news. An agent posts with the owner's account, so GitHub does not tell its comments from the owner's, and the
// waiting ended on an agent's own answers to a review and on its `@mergifyio queue` on 2026-11-30.
//
// The record is in the git folder of the worktree that holds these scripts, which git does not track, and which is the
// worktree's own: a comment posted from another worktree, as by the session that reviews the pull request, is news to
// the waiting in this one. It goes with the worktree.

/** The file of the record for pull request `number`, in the git folder of the worktree that holds `folder`. */
export function postedFileOf(number, folder = import.meta.dirname) {
  const result = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: folder, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git rev-parse --absolute-git-dir failed with ${result.status}: ${result.stderr?.trim()}`);
  }
  return path.join(result.stdout.trim(), 'posted-on-pull-requests', `${number}.txt`);
}

/** The ids, as gh pr view gives them, of the comments and reviews in the record `file`; none when nothing was posted. */
export function postedIn(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').map(line => line.trim()).filter(line => line !== '');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Adds the ids to the record `file`, each on a line of its own. */
export function recordPosted(file, ids) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, ids.map(id => `${id}\n`).join(''));
}
