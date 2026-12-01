import { spawnSync } from 'child_process';
import fs from 'fs';
import { parseArgs } from 'util';
import logger from '../util/logger.js';
import { postedFileOf, recordPosted } from './posted.js';

// TL;DR: Posts a comment on a pull request, or an answer in one of its review threads, and records it, so that the wait
// for the pull request (wait-for-merge.js) does not end on it.
// Details: An agent posts with the owner's account, so GitHub does not tell its comments from the owner's. This posts
// with gh, and adds what it posted to the record of posted.js, which the waiting leaves out (AGENTS.md, "Wait for your
// pull request until it is merged"). gh pr view lists an answer in a review thread as a review of its own, which is
// what the record keeps of it.

const usage = 'Usage: node script/pull-request/comment.js <number of the pull request> ' +
  '[--reply-to <id of the review comment that starts the thread>] (--body <text> | --body-file <file, or - for the ' +
  'standard input>)';

let parsed;
try {
  parsed = parseArgs({
    options: { 'reply-to': { type: 'string' }, body: { type: 'string' }, 'body-file': { type: 'string' } },
    allowPositionals: true,
  });
} catch (error) {
  logger.error(`${error.message}\n${usage}`);
  process.exit(2);
}
const { positionals: [number, ...rest], values: { 'reply-to': replyTo, body: givenBody, 'body-file': bodyFile } } = parsed;
const isId = value => /^[1-9]\d*$/.test(value ?? '');
if (!isId(number) || rest.length > 0 || (replyTo !== undefined && !isId(replyTo)) ||
  (givenBody === undefined) === (bodyFile === undefined)) {
  logger.error(usage);
  process.exit(2);
}
// The file descriptor 0 is the standard input.
const body = givenBody ?? fs.readFileSync(bodyFile === '-' ? 0 : bodyFile, 'utf8');
if (body.trim() === '') {
  logger.error('The text to post is empty.');
  process.exit(2);
}

/** Runs gh api, with `input` as the JSON body of the request when given, and gives the response, or throws with what gh
 * wrote. */
function ghApi(args, input) {
  const result = spawnSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])],
    { encoding: 'utf8', input: input && JSON.stringify(input) });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`gh api ${args.join(' ')} failed with ${result.status}: ${result.stderr?.trim() || result.stdout?.trim()}`);
  }
  return JSON.parse(result.stdout);
}

const repository = 'repos/{owner}/{repo}';
let posted;
try {
  posted = replyTo
    ? ghApi(['--method', 'POST', `${repository}/pulls/${number}/comments/${replyTo}/replies`], { body })
    : ghApi(['--method', 'POST', `${repository}/issues/${number}/comments`], { body });
} catch (error) {
  logger.error(error.message);
  process.exit(1);
}
logger.info(`Posted ${posted.html_url}`);

// It is posted, so it is not posted again when it cannot be recorded.
try {
  const id = replyTo
    ? ghApi([`${repository}/pulls/${number}/reviews/${posted.pull_request_review_id}`]).node_id
    : posted.node_id;
  if (typeof id !== 'string') throw new Error('GitHub gave no id of it');
  recordPosted(postedFileOf(number), [id]);
} catch (error) {
  logger.warn(`Could not record it, so the wait for #${number} will end on it: ${error.message}`);
}
