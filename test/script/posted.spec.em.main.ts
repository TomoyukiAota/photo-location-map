import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { postedFileOf, postedIn, recordPosted } from '../../script/pull-request/posted.js';
import { repositoryRoot } from '../test-util/repository.js';

describe('posted (script/pull-request/)', () => {
  it('keeps the record of each pull request in the git folder of the worktree, which git does not track', () => {
    const gitFolder = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: repositoryRoot, encoding: 'utf8' }).stdout.trim();
    assert.strictEqual(postedFileOf(7), path.join(gitFolder, 'posted-on-pull-requests', '7.txt'));
  });

  it('reads the ids that comment.js recorded, and none before it recorded any', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-posted-'));
    try {
      const file = path.join(folder, 'posted-on-pull-requests', '7.txt');
      assert.deepStrictEqual(postedIn(file), []);
      recordPosted(file, ['PRR_1']);
      recordPosted(file, ['IC_2']);
      assert.deepStrictEqual(postedIn(file), ['PRR_1', 'IC_2']);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
