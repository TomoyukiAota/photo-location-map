// What wait-for-merge.js makes of a pull request each time that it looks at it: whether to go on waiting, or to end
// and say why. It is kept apart from the waiting, so that the tests give it a pull request as gh describes one.
//
// The waiting ends on what changed since it began, so that it can be started again without ending at once on
// something that is already known, such as a conflict that waits for the owner. A required check that had failed or
// been canceled when it began is said too, once it has stayed so for a few minutes, as nothing moves the pull request
// until it is run again or fixed: on #900, GitHub canceled the macOS job for want of a runner before the pull request was
// opened, and the waiting said nothing of it. A check that is run again has a check run of its own by then, which gh
// lists in its place.
// It says all that changed at once: what it left unsaid would be known when it is started again, and never said.

/** The label with which Mergify puts a pull request of the owner in its merge queue, which merges it (.mergify.yml). */
export const label = 'automerge';

/** The branch that the merge queue merges into: it queues only a pull request aimed at it (.mergify.yml). A pull request
 * that builds on another one is aimed at that one's branch until that branch is merged, when GitHub aims it at main, as
 * the repository deletes a branch once it is merged. */
export const mainBranch = 'main';

/** The labels that Mergify gives a pull request while it is in the merge queue, and once it took it out of the queue,
 * as when its test on top of main failed: the defaults of queued_label and dequeued_label, which .mergify.yml keeps. */
export const queuedLabel = 'queued';
export const dequeuedLabel = 'dequeued';

/** How long a pull request with the label may stay out of the merge queue once its required checks have passed, before
 * Mergify is taken to have missed it: Mergify queues it within a minute or so. */
export const unqueuedLimitMinutes = 10;

/** How long a required check may have no check run while no other required check is pending, before its workflow is
 * taken not to have started, as when a workflow file has an error. A part of the tests that is run again takes about 15
 * minutes, after which the check of its gate comes back. */
export const missingLimitMinutes = 30;

/** How long a required check that had failed or been canceled when the waiting began may stay so, the same check run,
 * before it is said. gh lists the check run of a job that is run again in place of the failed one once GitHub has
 * queued it: of #900's macOS job, it listed only the second run. The minutes leave room for an agent that starts the
 * waiting right after it ran the job again. */
export const failedAtStartLimitMinutes = 5;

/** The fields that wait-for-merge.js asks `gh pr view` for. */
export const viewFields = 'number,state,mergedAt,mergeable,mergeStateStatus,labels,headRefOid,baseRefName,reviews,comments';

/** The fields that wait-for-merge.js asks `gh pr checks` for. */
export const checkFields = 'name,event,bucket,link';

/** Where wait-for-merge.js reads, with `gh api`, the checks that branch protection requires of main, which are those
 * that Mergify waits for (.mergify.yml): the `context` of each of its `checks` is the name of one. */
export const requiredChecksPath = `repos/{owner}/{repo}/branches/${mainBranch}/protection/required_status_checks`;

/** Logins of the apps whose comments on a pull request are summaries that they keep editing, CodeRabbit's of its
 * review and Mergify's of its queue: their comments are there from the start. Their reviews count. */
const summaryCommenters = new Set(['coderabbitai', 'mergify']);

/** A comment that is only a command to Mergify, such as `@mergifyio queue`, with which an agent puts its pull request
 * in the queue again: Mergify answers it, and it asks nothing of the agent, whoever posted it. */
const mergifyCommand = /^@mergify(io)?[ \t]+\S.*$/i;

/** The reviews and the comments of people on the pull request, oldest first, as { id, author, at }: a new one is told
 * by its id, so that one that takes the place of a deleted one is new too. A comment that is only a command to Mergify
 * is left out. */
export function feedbackOf(pullRequest) {
  const reviews = (pullRequest.reviews ?? [])
    .filter(review => review.state !== 'PENDING')
    .map(review => ({ id: review.id, author: review.author?.login, at: review.submittedAt }));
  const comments = (pullRequest.comments ?? [])
    .filter(comment => !summaryCommenters.has(comment.author?.login) && !mergifyCommand.test(comment.body?.trim() ?? ''))
    .map(comment => ({ id: comment.id, author: comment.author?.login, at: comment.createdAt }));
  return [...reviews, ...comments].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** Those of the checks of a pull request, from `gh pr checks --json <checkFields>`, that main requires, given their
 * names from `requiredChecksPath` (none when they could not be read). wait-for-merge.js picks the required checks so
 * while a pull request is aimed at another branch: `gh pr checks --required` lists those that the branch that it is
 * aimed at requires, and no branch but main requires any, so it listed none for #908 while that was aimed at the branch
 * of #903. */
export function checksRequiredByMain(checks, requiredNames = []) {
  return checks.filter(check => requiredNames.includes(check.name));
}

/** The required checks that failed or were canceled, from `gh pr checks --required --json <checkFields>`. A job that
 * is run again is a check of its own, with a link of its own. */
function failedChecksOf(checks) {
  return checks.filter(check => check.bucket === 'fail' || check.bucket === 'cancel');
}

/** What the waiting says of the failed or canceled checks `checks`: each, with its run and what happened to it. */
function failuresOf(checks) {
  return checks
    .map(check => `${check.name} of the ${check.event} run ${check.bucket === 'cancel' ? 'was canceled' : 'failed'}`)
    .join(', ');
}

/** The buckets of `gh pr checks` of a check that has ended: passed, skipped, failed or canceled. */
const endedBuckets = new Set(['pass', 'skipping', 'fail', 'cancel']);

/** Those of `requiredNames`, the checks that branch protection requires (none when they could not be read), that have no
 * check run yet, given the required checks that `gh pr checks --required --json <checkFields>` lists. gh lists a check
 * only once it has a check run, and a job that needs other jobs has none until they have ended: `test (ubuntu)`, which
 * reports the two parts of the tests on Ubuntu, has none while they run. Nor has it while one of them is run again: gh
 * then lists neither its new check run nor its failed one, as for `test (windows-latest)` and `test (macos-arm64)`, then
 * a gate too, while parts of theirs were run again on #829. */
function missingNamesOf(checks, requiredNames = []) {
  return requiredNames.filter(name => !checks.some(check => check.name === name));
}

/** What is known when the waiting begins, given the pull request and its required checks as `assess` takes them. */
export function startOf(pullRequest, checks) {
  return {
    feedback: feedbackOf(pullRequest).map(item => item.id),
    failedChecks: failedChecksOf(checks).map(check => check.link),
    failedAtStart: failedChecksOf(checks).map(check => check.link),
    failedAtStartSince: undefined,
    conflicting: pullRequest.mergeable === 'CONFLICTING',
    base: pullRequest.baseRefName,
    dequeued: hasLabel(pullRequest, dequeuedLabel),
    unqueuedSince: undefined,
    commit: pullRequest.headRefOid,
    missingSince: undefined,
  };
}

/** Whether the pull request has the label `name`. */
function hasLabel(pullRequest, name) {
  return (pullRequest.labels ?? []).some(each => each.name === name);
}

/**
 * What to do about the pull request, given it from `gh pr view --json <viewFields>`, its required checks from
 * `gh pr checks --required --json <checkFields>` (from `checksRequiredByMain` while it is aimed at another branch than
 * main), what was seen before (from `startOf`, then from the last call), the time in milliseconds, the names of the
 * checks that branch protection requires (from `requiredChecksPath`), or undefined when they could not be read, and the
 * ids of the comments and reviews that the agent posted with comment.js, as posted.js reads them.
 *
 * Returns `{ end: true, merged, message }` to stop waiting, or `{ end: false, status, seen }` to look again later.
 */
export function assess(pullRequest, checks, seen, now, requiredNames, posted = []) {
  const name = `#${pullRequest.number}`;
  const commit = String(pullRequest.headRefOid).slice(0, 8);
  const base = pullRequest.baseRefName;
  const end = (merged, message) => ({ end: true, merged, message });

  if (pullRequest.state === 'MERGED') {
    const into = base === mainBranch ? '' : ` into ${base}`;
    return end(true, `${name} was merged${into} at ${pullRequest.mergedAt}. Go on with the next step of the work.`);
  }
  if (pullRequest.state === 'CLOSED') {
    return end(false, `${name} was closed without being merged.`);
  }

  // What needs the agent, each on a line of its own.
  const news = [];

  // `mergeable` is about the branch that the pull request is aimed at. Once GitHub has aimed it at main instead, a
  // conflict is one with main, which is news even when it conflicted with the other branch before.
  const conflicting = pullRequest.mergeable === 'CONFLICTING';
  if (conflicting && !(seen.conflicting && seen.base === base)) {
    news.push(base === mainBranch
      ? `${name} conflicts with main, so the merge queue cannot test it on top of main: merge main into its branch, ` +
        'resolve the conflicts, and push.'
      : `${name} conflicts with ${base}, the branch that it is aimed at: merge ${base} into its branch, resolve the ` +
        'conflicts, and push.');
  }

  const classify = 'read the log, and classify the failure before running it again (AGENTS.md, "Classify a CI failure ' +
    'before rerunning it").';
  const newlyFailed = failedChecksOf(checks).filter(check => !seen.failedChecks.includes(check.link));
  if (newlyFailed.length > 0) {
    news.push(`On ${commit} of ${name}, ${failuresOf(newlyFailed)}: ${classify}`);
  }

  // A required check that had failed or been canceled when the waiting began, and is still the same check run: one
  // that is run again leaves this list, and its run is a new check if it fails again. gh lists a check of a name once,
  // its latest run, but a failed run beside another of the same name would be one that is run again too.
  const failedAtStart = failedChecksOf(checks).filter(check => seen.failedAtStart.includes(check.link)
    && !checks.some(other => other.name === check.name && other.link !== check.link));
  const failedAtStartSince = failedAtStart.length > 0 ? (seen.failedAtStartSince ?? now) : undefined;
  if (failedAtStart.length > 0 && now - failedAtStartSince >= failedAtStartLimitMinutes * 60_000) {
    news.push(`On ${commit} of ${name}, ${failuresOf(failedAtStart)} before the waiting began, and ` +
      `${failedAtStart.length === 1 ? 'was' : 'were'} not run again in the ${failedAtStartLimitMinutes} minutes since: ` +
      classify);
  }

  // The agent posts with the owner's account, so GitHub does not tell its comments from the owner's: those that it
  // posted with comment.js are told by that script's record of them.
  const feedback = feedbackOf(pullRequest);
  const newFeedback = feedback.filter(item => !seen.feedback.includes(item.id) && !posted.includes(item.id));
  if (newFeedback.length > 0) {
    const authors = [...new Set(newFeedback.map(item => item.author))].join(', ');
    news.push(`${name} has a new review or comment by ${authors}: change what it is right about, and answer the ` +
      'rest with script/pull-request/comment.js, whose comments the waiting leaves out. Take the label ' +
      `${label} off while you change the pull request.`);
  }

  const dequeued = hasLabel(pullRequest, dequeuedLabel);
  if (dequeued && !seen.dequeued) {
    news.push(`${name} was taken out of the merge queue (label ${dequeuedLabel}): its test on top of main failed, or ` +
      'it changed. Read the comment of Mergify on it, and the log of the failed check of its draft pull request ' +
      '"merge queue: …", and classify the failure (AGENTS.md, "Classify a CI failure before rerunning it").');
  }

  // A required check that has had no check run for long, while no other is pending, may never get one: its workflow
  // may not have started. A new commit, of which gh lists no check at first, starts the time again.
  const missing = missingNamesOf(checks, requiredNames);
  const missingAlone = missing.length > 0 && checks.every(check => endedBuckets.has(check.bucket));
  const missingBefore = seen.commit === pullRequest.headRefOid ? seen.missingSince : undefined;
  const missingSince = missingAlone ? (missingBefore ?? now) : undefined;
  if (missingAlone && now - missingSince >= missingLimitMinutes * 60_000) {
    const [what, workflow] = missing.length === 1
      ? [`the required check ${missing[0]} has`, 'its workflow']
      : [`the required checks ${missing.join(', ')} have`, 'their workflows'];
    news.push(`On ${commit} of ${name}, ${what} had no check run for ${missingLimitMinutes} minutes, and no other ` +
      `required check is pending: ${workflow} may not have started, as when a workflow file has an error. Look at ` +
      `the runs of ${commit} in the Actions tab.`);
  }

  // Mergify did not queue a pull request that can be: it may have taken it out of the queue without the label. A
  // required check that has no check run yet is pending. Mergify queues no pull request aimed at another branch than
  // main.
  const labeled = hasLabel(pullRequest, label);
  const queued = hasLabel(pullRequest, queuedLabel);
  const required = [...checks, ...missing.map(each => ({ name: each, bucket: 'pending' }))];
  const checksPassed = required.length > 0 && required.every(check => check.bucket === 'pass' || check.bucket === 'skipping');
  const unqueued = base === mainBranch && labeled && checksPassed && !queued && !conflicting;
  const unqueuedSince = unqueued ? (seen.unqueuedSince ?? now) : undefined;
  if (unqueued && now - unqueuedSince >= unqueuedLimitMinutes * 60_000) {
    news.push(`${name} has had the label ${label} and passed its required checks for ${unqueuedLimitMinutes} ` +
      'minutes, but is not in the merge queue: read its check "Mergify Merge Queue", which says why.');
  }

  if (news.length > 0) return end(false, news.join('\n'));

  return {
    end: false,
    status: statusOf(pullRequest, required, { labeled, queued, conflicting }),
    seen: {
      feedback: feedback.map(item => item.id),
      failedChecks: [...seen.failedChecks, ...newlyFailed.map(check => check.link)],
      failedAtStart: failedAtStart.map(check => check.link),
      failedAtStartSince,
      conflicting,
      base,
      dequeued,
      unqueuedSince,
      commit: pullRequest.headRefOid,
      missingSince,
    },
  };
}

/** A line about where the pull request stands, which wait-for-merge.js writes when it changes. */
function statusOf(pullRequest, checks, { labeled, queued, conflicting }) {
  const base = pullRequest.baseRefName;
  if (conflicting) return `conflicts with ${base}`;
  const commit = String(pullRequest.headRefOid).slice(0, 8);
  const count = bucket => checks.filter(check => check.bucket === bucket).length;
  const done = count('pass') + count('skipping');
  const counts = `${done} of ${checks.length} required checks passed, ${count('pending')} pending, ` +
    `${failedChecksOf(checks).length} failed`;
  if (base !== mainBranch) return `${commit}: aimed at ${base} until that branch is merged into main, ${counts}`;
  if (!labeled) return `waits for the label ${label}`;
  return `${commit}: ${queued ? 'in the merge queue' : 'not in the merge queue'}, ${counts}`;
}
