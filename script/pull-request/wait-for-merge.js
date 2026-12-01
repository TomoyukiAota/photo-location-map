import { spawnSync } from 'child_process';
import { setTimeout as sleep } from 'timers/promises';
import logger from '../util/logger.js';
import { assess, checkFields, checksRequiredByMain, mainBranch, requiredChecksPath, startOf, viewFields } from './merge-wait.js';
import { postedFileOf, postedIn } from './posted.js';

// TL;DR: Waits until a pull request is merged, or until it needs the agent that opened it, and says which.
// Details: Mergify's merge queue merges a pull request with the label automerge, or takes it out of the queue, by itself
// (.mergify.yml), and nothing tells the agent that opened it. So the agent runs this in the background once it has
// opened the pull request (AGENTS.md, "Wait for your pull request until it is merged"), and Claude Code wakes the agent
// when it ends. It looks at the pull request with gh every minute, and ends on what changed since it began
// (merge-wait.js): exit code 0 when the pull request is merged, 1 when it needs the agent, and 2 when it cannot look.
// It reports a failed check itself even where the Claude desktop app's Auto-fix is on: Auto-fix did not wake the
// session of #737 for any of the four checks that were canceled or failed on it, which another agent found and ran
// again instead. It does not take for news what the agent posted with comment.js, which records it (posted.js).

const usage = 'Usage: node script/pull-request/wait-for-merge.js <number of the pull request>';
const intervalMinutes = 1;
const limitHours = 24;
const attemptsInARow = 5;
/** How long after a look that would end the waiting it reads the record of comment.js again, which records what it
 * posted a moment after GitHub has it, before it ends. */
const recheckSeconds = 10;

const [number, ...rest] = process.argv.slice(2);
if (!/^[1-9]\d*$/.test(number ?? '') || rest.length > 0) {
  logger.error(usage);
  process.exit(2);
}

/** Runs gh, and gives what it wrote as JSON, or throws with what it wrote to stderr. */
function gh(args, { noneWhen } = {}) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  const output = result.stdout?.trim();
  if (result.error) throw result.error;
  // gh pr checks writes the checks even when some are pending or failed, which its exit code reflects.
  if (output) return JSON.parse(output);
  if (noneWhen?.test(result.stderr)) return [];
  throw new Error(`gh ${args.join(' ')} failed with ${result.status}: ${result.stderr?.trim()}`);
}

/** The names of the checks that branch protection requires of main, or undefined, with a warning, when they cannot be
 * read. gh pr checks lists a required check only once it has a check run, so merge-wait.js counts one of these that
 * gh does not list as pending. They are read once, when the waiting begins. */
function readRequiredNames() {
  try {
    const result = spawnSync('gh', ['api', requiredChecksPath], { encoding: 'utf8' });
    if (result.error) throw result.error;
    // gh api writes the body of an error response too, as when the branch is not protected, so its exit code tells.
    if (result.status !== 0) {
      throw new Error(`gh api ${requiredChecksPath} failed with ${result.status}: ${result.stderr?.trim()}`);
    }
    const names = JSON.parse(result.stdout).checks?.map(check => check.context);
    if (!names?.every(name => typeof name === 'string')) throw new Error(`gh api ${requiredChecksPath} gave no checks`);
    return names;
  } catch (error) {
    logger.warn('Could not read the checks that branch protection requires of main, so only the required checks that ' +
      `have a check run are counted: ${error.message}`);
    return undefined;
  }
}

/** The pull request and its required checks, as merge-wait.js takes them, or undefined to look again later. */
function look() {
  const pullRequest = gh(['pr', 'view', number, '--json', viewFields]);
  // Until the checks of a new commit are reported, gh says that there are none. --required lists the checks that the
  // branch that the pull request is aimed at requires, and no branch but main requires any: while it is aimed at
  // another, as one that builds on another pull request is, the checks that main requires are picked by their names.
  const checks = pullRequest.baseRefName === mainBranch
    ? gh(['pr', 'checks', number, '--required', '--json', checkFields], { noneWhen: /no (required )?checks/i })
    : checksRequiredByMain(gh(['pr', 'checks', number, '--json', checkFields], { noneWhen: /no checks/i }), requiredNames);
  // gh pr checks reads the checks of the pull request's latest commit by itself. When a commit was pushed between the
  // two, the checks may not be those of the commit that the pull request was read with, so this look is left out.
  const { headRefOid } = gh(['pr', 'view', number, '--json', 'headRefOid']);
  return headRefOid === pullRequest.headRefOid ? { pullRequest, checks } : undefined;
}

/** The file in which comment.js records what it posted on the pull request, or undefined, with a warning, when it
 * cannot be found. */
function findPostedFile() {
  try {
    return postedFileOf(number);
  } catch (error) {
    logger.warn(`Could not find the record of what comment.js posted, so the waiting ends on that too: ${error.message}`);
    return undefined;
  }
}

/** The ids of the comments and reviews that comment.js posted on the pull request, from its record. */
function readPosted() {
  if (!postedFile) return [];
  try {
    return postedIn(postedFile);
  } catch (error) {
    logger.warn(`Could not read the record of what comment.js posted: ${error.message}`);
    return [];
  }
}

const requiredNames = readRequiredNames();
const postedFile = findPostedFile();
const startedAt = Date.now();
let seen;
let status;
let failuresInARow = 0;
for (;;) {
  let looked;
  try {
    looked = look();
    failuresInARow = 0;
  } catch (error) {
    failuresInARow += 1;
    logger.warn(`Could not look at #${number} (${failuresInARow} of ${attemptsInARow} times in a row): ${error.message}`);
    if (failuresInARow >= attemptsInARow) process.exit(2);
  }

  if (looked) {
    seen ??= startOf(looked.pullRequest, looked.checks);
    const now = Date.now();
    const assessed = () => assess(looked.pullRequest, looked.checks, seen, now, requiredNames, readPosted());
    let result = assessed();
    // A look between comment.js's posting and its recording would take the agent's own comment for news.
    if (result.end && !result.merged) {
      await sleep(recheckSeconds * 1000);
      result = assessed();
    }
    if (result.end) {
      logger.info(result.message);
      process.exit(result.merged ? 0 : 1);
    }
    seen = result.seen;
    if (result.status !== status) {
      status = result.status;
      logger.info(`#${number} ${status}`);
    }
  }

  if (Date.now() - startedAt >= limitHours * 3_600_000) {
    logger.info(`#${number} is still open after ${limitHours} hours: tell the owner, and stop waiting for it.`);
    process.exit(1);
  }
  await sleep(intervalMinutes * 60_000);
}
