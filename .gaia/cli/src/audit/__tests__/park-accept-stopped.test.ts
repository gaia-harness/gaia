import {describe, expect, test} from 'vitest';
import {SUMMARY_MARKER} from '../comment.js';
import {PARK_COMMENT_MARKER} from '../publish-comments.js';
import {publishVerdict} from '../publish.js';
import {argvOf, fakeEffects, ok} from './fake-effects.js';
import {
  failingSummaryPost,
  finding,
  github,
  isParkCommentDeleted,
  isReferenceScan,
  parkArguments,
  parked,
  published,
  RECORDS,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

describe('a park that stopped on findings', () => {
  test('numbers them most severe first in the stopping file, and the park script never comments', () => {
    const effects = published(parked);

    expect(stoppingFile(effects)).toMatchObject({
      findings: [
        {id: 'review#1', isSecurity: true, number: 1, severity: 'Critical'},
        {id: 'review#2', number: 2, severity: 'Major'},
      ],
      head: HEAD,
    });
    expect(parkArguments(effects)).toContain('--no-comment');
  });

  test('interactive: the summary comment lists what blocks the merge, leaves the question to the session, and no park comment is posted', () => {
    const effects = published({
      ...parked,
      findings: [...parked.stoppingFindings],
    });
    const comment = effects.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain(
      'The session that ran the audit asks what to do next.'
    );
    expect(comment).toContain('### Blocking the merge');
    expect(comment).toContain(
      '- 🔴 **Major** · the reader dereferences a null id.'
    );
    expect(comment).not.toContain('What you can do');
    expect(comment).not.toContain('audit-accept');
    expect(comment).not.toContain('src/b.ts');
    expect(comment).not.toContain('the token is logged');
    expect(effects.files.has(`${FOLDER}/park-comment.md`)).toBe(false);
  });

  test('unattended: the park script posts the rendered park comment, and the summary comment carries no steps', () => {
    const effects = published({...parked, isUnattended: true});
    const park = effects.files.get(`${FOLDER}/park-comment.md`) ?? '';
    const parkCall = parkArguments(effects);

    expect(parkCall).not.toContain('--no-comment');
    expect(parkCall[parkCall.indexOf('--body-file') + 1]).toBe(
      `${FOLDER}/park-comment.md`
    );
    expect(park.startsWith('**The audit stopped')).toBe(true);
    expect(park).toContain(
      '**The audit stopped on this pull request and needs you.**'
    );
    expect(park).toContain('> **2. Major** · `src/a.ts:3`');
    expect(park).toContain('audit-accept 12 1: <why this is by design>');
    expect(park).toContain('audit-accept 12 2: <why this is by design>');
    expect(park).toContain(
      'put a list or a range in place of the number, such as `1,2` or `1-2`'
    );
    expect(park).toContain(
      '<main checkout>/.gaia/cli/gaia audit run --pr 12 --root "$PWD"'
    );
    expect(park).toContain(`commit ${HEAD.slice(0, 7)}.`);
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'What you can do'
    );
  });

  test('unattended: a blocking row carries the number its accept line takes, a hidden security finding counted', () => {
    const effects = published({
      ...parked,
      findings: [...parked.stoppingFindings],
      isUnattended: true,
    });
    const comment = effects.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain('<br>Finding 2');
    expect(comment).not.toContain('Finding 1');
  });

  test('unattended: a park with more findings than an accept line can number offers no accept line and says why', () => {
    const effects = published({
      ...parked,
      isUnattended: true,
      stoppingFindings: Array.from({length: 100}, (_, index) =>
        finding({id: `review#${index + 1}`})
      ),
    });
    const comment = effects.files.get(`${FOLDER}/park-comment.md`) ?? '';

    expect(comment).toContain('**Accepting is not available:**');
    expect(comment).not.toContain('audit-accept 12');
  });

  test('unattended: a park comment the reference scan flags is not handed to the park script, which still parks', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.startsWith('**The audit stopped') === true ?
          {exitCode: 1, stderr: '', stdout: 'line 3: [local path]\n'}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('unattended: a park comment the scrub withheld is not handed to the park script, and the summary carries the block', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.startsWith('**The audit stopped') === true ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      'park-comment-dropped'
    );
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('unattended: a withheld park comment deletes the earlier park comment', () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.options?.input?.startsWith('**The audit stopped') === true) {
          return {exitCode: 2, stderr: 'cannot scan', stdout: ''};
        }

        if (isGh(call, 'api', 'user')) return ok('someone\n');

        if (
          argvOf(call).some((argument) =>
            argument.includes(PARK_COMMENT_MARKER)
          )
        ) {
          return ok('4242\n');
        }

        return github(call);
      },
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    expect(effects.runs.map(argvOf)).toContainEqual([
      'gh',
      'api',
      '--method',
      'DELETE',
      'repos/o/r/issues/comments/4242',
    ]);
  });

  test('unattended: a withheld park comment is deleted even when the summary post then fails', () => {
    // The second post is the one that takes the park block back.
    const effects = failingSummaryPost(true, 2);

    expect(() =>
      publishVerdict(
        contextFor(effects),
        summary({...parked, isUnattended: true})
      )
    ).toThrow('offline');
    expect(isParkCommentDeleted(effects)).toBe(true);
  });

  test('attended: the earlier park comment stays when the summary post fails', () => {
    const effects = failingSummaryPost(false, 1);

    expect(() => publishVerdict(contextFor(effects), summary(parked))).toThrow(
      'offline'
    );
    expect(isParkCommentDeleted(effects)).toBe(false);
  });

  test('unattended: when no scan can run, the summary is withheld to its marker and no park comment is posted', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        isReferenceScan(call) ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    expect(parkArguments(effects)).toContain('--no-comment');
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toBe(
      `${SUMMARY_MARKER}\n[withheld: the machine-local reference scan could not run. Run the audit again.]\n`
    );
  });

  test('unattended: a park comment its own scrub passed is posted, even when its stop reason was withheld', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        isReferenceScan(call) && call.options?.input === parked.reason ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true, stoppingFindings: []})
    );

    expect(parkArguments(effects)).toContain('--body-file');
  });

  test('a merge-base park script without the comment flags is handed the detail alone', () => {
    const effects = fakeEffects({onRun: github});

    effects.files.set(
      '/machinery/.gaia/scripts/autonomy-park.sh',
      'usage: autonomy-park.sh --reason <code> [--detail <text>]\n'
    );
    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--detail');
    expect(parkCall).not.toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    // That script's own comment has no accept line, so the summary carries them.
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('the unfixed diverted security findings go to the local security record, with their detail', () => {
    const effects = published({
      ...parked,
      findings: [
        finding({id: 'review#3', isSecurity: true, outcome: 'fixed'}),
        finding({
          id: 'review#4',
          isSecurity: true,
          outcome: 'recorded',
          trackedFile: 'src/a.ts',
        }),
        finding({
          file: 'src/b.ts',
          id: 'review#5',
          outcome: 'recorded',
          summary: 'the writer drops a row',
        }),
      ],
    });

    expect(
      JSON.parse(effects.files.get(`${RECORDS}/security-12.json`) ?? '{}')
    ).toEqual({
      findings: [
        {
          failureScenario: 'a null id crashes the reader',
          file: 'src/a.ts',
          id: 'review#4',
          line: 3,
          outcome: 'recorded',
          severity: 'Major',
          summary: 'the reader dereferences a null id',
        },
      ],
      head: HEAD,
      pr: 12,
      schema: 1,
      withheldProblems: [
        JSON.stringify(['src/a.ts', 'the reader dereferences a null id']),
      ],
    });
  });

  test('a park on anything but findings offers no accept and empties the stopping file', () => {
    const effects = published({
      isUnattended: true,
      reason: 'CI red: lint',
      verdict: 'parked',
    });

    expect(stoppingFile(effects).findings).toEqual([]);
    expect(effects.files.get(`${FOLDER}/park-comment.md`)).toContain(
      'It stopped before it could finish:\n\n> CI red: lint'
    );
    expect(effects.files.get(`${FOLDER}/park-comment.md`)).not.toContain(
      'audit-accept'
    );
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'audit-accept'
    );
  });
});
