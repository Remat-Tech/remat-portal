import { describe, expect, it } from 'vitest';
import type {
  ReportActivity,
  ReportContents,
  ReportSection,
  ReportStageMove,
  ReportStep,
} from '../../src/apps/clients/meeting-report.js';
import {
  ceoReportSections,
  clientUpdates,
  filledAgain,
  meetingReportSections,
} from '../../src/apps/clients/report-words.js';

/** The words a report starts with, with no database: the user, 8 December 2026. */

const ECOBANK = { id: '1', name: 'Ecobank' };
const ADB = { id: '2', name: 'ADB' };
const CREDIT = { id: '9', product: 'CreditStudio' };

function contents(change: Partial<ReportContents> = {}): ReportContents {
  return { activities: [], stageMoves: [], stepsDone: [], stepsOverdue: [], pocs: [], ...change };
}

function activity(change: Partial<ReportActivity> = {}): ReportActivity {
  return {
    id: '1',
    happenedOn: '2026-12-01',
    kind: 'CALL',
    client: ECOBANK,
    deal: null,
    withWhom: null,
    outcome: null,
    ...change,
  };
}

function move(change: Partial<ReportStageMove> = {}): ReportStageMove {
  return {
    id: '1',
    movedOn: '2026-12-01',
    client: ECOBANK,
    deal: CREDIT,
    from: 'DISCOVERY',
    to: 'QUALIFICATION',
    outcome: 'OPEN',
    note: null,
    by: { id: '40', name: 'Ama Mensah' },
    ...change,
  };
}

function step(change: Partial<ReportStep> = {}): ReportStep {
  return {
    id: '1',
    description: 'Send the pricing',
    client: ECOBANK,
    deal: null,
    dueOn: '2026-12-08',
    doneOn: null,
    ...change,
  };
}

/** What is said of Ecobank. */
function said(change: Partial<ReportContents>, next: ReportStep[] = []): string | undefined {
  return clientUpdates(contents(change), next).find((one) => one.client.id === '1')?.text;
}

describe('a client’s paragraph', () => {
  it('says what was done, what came of it, what the deal did and what is next', () => {
    expect(
      said(
        {
          activities: [
            activity({
              kind: 'DEMO',
              deal: CREDIT,
              withWhom: 'Hamza',
              outcome: 'They want a second\none',
            }),
          ],
          stageMoves: [move({ to: 'DEMO' })],
          stepsDone: [step({ description: 'Book the demo.' })],
          stepsOverdue: [step({ description: 'Send the NDA', dueOn: '2026-12-02' })],
        },
        [step(), step({ id: '2', description: 'Call back', dueOn: '2026-12-10' })],
      ),
    ).toBe(
      'A demo of CreditStudio was given to Hamza on 1 December. They want a second one. ' +
        'The CreditStudio opportunity moved from Discovery to Demo. ' +
        'The step to book the demo was completed. ' +
        'The step to send the NDA (due 2 December) remains outstanding. ' +
        'The next steps are to send the pricing by 8 December and to call back by 10 December.',
    );
  });

  /* The user, 9 December 2026: in the words of the team's own weekly report. */
  it('reads as the team writes, a later call a follow-up', () => {
    expect(
      said({
        activities: [
          activity({ kind: 'MEETING', withWhom: 'ADB', outcome: 'An installation was agreed' }),
          activity({ withWhom: 'ADB', happenedOn: '2026-12-03' }),
          activity({ kind: 'DEMO', happenedOn: '2026-12-04' }),
        ],
      }),
    ).toBe(
      'A meeting was held with ADB on 1 December. An installation was agreed. ' +
        'A follow-up call was held with ADB on 3 December. A further demo was given on 4 December.',
    );
  });

  it('quotes a step that is not written as something to do', () => {
    expect(
      said({ activities: [activity()] }, [step({ description: 'Pricing for the board' })]),
    ).toBe(
      'A call was held on 1 December. The next step is “Pricing for the board” by 8 December.',
    );
    expect(
      said({
        stepsDone: [
          step(),
          step({ id: '2', description: 'Book the demo' }),
          step({ id: '3', description: 'Call Ama' }),
        ],
      }),
    ).toBe('The steps to send the pricing, to book the demo and to call Ama were completed.');
  });

  it('says each kind of thing logged in its own words, and a note as it was typed', () => {
    const one = (kind: ReportActivity['kind']) =>
      said({ activities: [activity({ kind, deal: CREDIT, outcome: 'Noted.' })] });

    expect(one('CALL')).toBe('A call regarding CreditStudio was held on 1 December. Noted.');
    expect(one('MEETING')).toBe('A meeting regarding CreditStudio was held on 1 December. Noted.');
    expect(one('PROPOSAL')).toBe('A proposal for CreditStudio was sent on 1 December. Noted.');
    expect(one('FINANCIALS')).toBe('Financials for CreditStudio were sent on 1 December. Noted.');
    expect(one('NOTE')).toBe('Noted.');
  });

  it('says what a deal did once, however many times it moved', () => {
    const moved = (...moves: Partial<ReportStageMove>[]) => said({ stageMoves: moves.map(move) });

    expect(moved({}, { from: 'QUALIFICATION', to: 'PROPOSAL' })).toBe(
      'The CreditStudio opportunity moved from Discovery to Proposal.',
    );
    expect(moved({ from: null, to: 'DISCOVERY' })).toBe(
      'A new CreditStudio opportunity was opened.',
    );
    expect(moved({ from: null, to: 'DISCOVERY' }, {})).toBe(
      'A new CreditStudio opportunity was opened and has progressed to Qualification.',
    );
    expect(moved({ from: 'NEGOTIATION', to: 'CLOSE', outcome: 'WON' })).toBe(
      'The CreditStudio contract was signed.',
    );
    expect(
      moved(
        { from: 'NEGOTIATION', to: 'CLOSE', outcome: 'WON' },
        { from: 'CLOSE', to: 'IMPLEMENTATION', outcome: 'WON' },
      ),
    ).toBe('The CreditStudio contract was signed, and the deal has since moved to Implementation.');
    expect(moved({ from: 'DEMO', to: 'DEMO', outcome: 'LOST' })).toBe(
      'The CreditStudio opportunity was lost at the Demo stage.',
    );
    /* There and back: nothing to say, and nothing else happened, so no paragraph. */
    expect(moved({}, { from: 'QUALIFICATION', to: 'DISCOVERY' })).toBeUndefined();
  });

  it('is only of a client something happened with, in the order they came up', () => {
    const updates = clientUpdates(
      contents({ activities: [activity({ client: ADB }), activity()] }),
      [step({ client: { id: '3', name: 'GCB' } })],
    );

    expect(updates.map((one) => one.client.name)).toEqual(['ADB', 'Ecobank']);
  });
});

describe('a meeting report’s sections', () => {
  it('start with each client’s paragraph filled in, and the rest for its author', () => {
    const text = 'A call was held on 1 December.';

    expect(meetingReportSections(contents({ activities: [activity()] }), [])).toEqual([
      { key: 'OVERVIEW', heading: 'Overview', body: null },
      {
        key: 'CLIENT_1',
        heading: 'Ecobank',
        group: 'Client and Project Updates',
        body: text,
        filled: text,
      },
      { key: 'ACHIEVEMENTS', heading: 'Key Achievements', list: true, body: null },
      { key: 'SUMMARY', heading: 'Overall Summary', body: null },
    ]);
  });

  it('are kept to what a section may hold', () => {
    const [, ecobank] = meetingReportSections(
      contents({ activities: [activity({ kind: 'NOTE', outcome: 'x'.repeat(12_000) })] }),
      [],
    );

    expect(ecobank.body).toHaveLength(10_000);
    expect(ecobank.body?.endsWith('…')).toBe(true);
  });
});

describe('a CEO report’s sections', () => {
  const WEEK = { from: '2026-11-30', to: '2026-12-04' };
  const KETA = { id: '3', name: 'Keta Savings' };

  /* The company's pipeline, every section of it, and nothing of who did what: 9 December 2026. */
  it('are written from the company’s work, every one of them', () => {
    const sections = ceoReportSections(
      contents({
        activities: [
          activity({ kind: 'DEMO', deal: CREDIT, outcome: 'They want a price.' }),
          activity({ client: ADB, kind: 'PROPOSAL', happenedOn: '2026-12-02' }),
        ],
        stageMoves: [
          move({
            client: KETA,
            deal: { id: '8', product: 'OnboardStudio' },
            from: 'NEGOTIATION',
            to: 'CLOSE',
            outcome: 'WON',
          }),
          move({ client: ADB, deal: { id: '7', product: 'Cloud9' }, from: null, to: 'DISCOVERY' }),
          move({ to: 'DEMO' }),
        ],
        stepsOverdue: [step({ description: 'Send the NDA', dueOn: '2026-12-01' })],
        pocs: [
          {
            id: '5',
            client: KETA,
            line: 'Riskflow',
            startedOn: '2026-11-01',
            decisionOn: '2027-01-10',
            healthAtEnd: 'AT_RISK',
            changes: [],
            ended: null,
          },
        ],
      }),
      [
        step({ dueOn: '2026-12-08' }),
        step({ id: '2', client: ADB, description: 'Quarterly review', dueOn: '2026-12-11' }),
        /* More than a week after: not a priority yet. */
        step({ id: '3', client: KETA, description: 'Call them', dueOn: '2026-12-12' }),
      ],
      WEEK,
    );
    const said = Object.fromEntries(sections.map(({ key, body }) => [key, body]));

    expect(sections.map(({ key, group }) => [key, group])).toEqual([
      ['EXECUTIVE_SUMMARY', undefined],
      ['CLIENT_1', 'Key Operational Activities'],
      ['CLIENT_2', 'Key Operational Activities'],
      ['CLIENT_3', 'Key Operational Activities'],
      ['ACHIEVEMENTS', undefined],
      ['OUTSTANDING', undefined],
      ['PRIORITIES', undefined],
      ['CONCLUSION', undefined],
    ]);
    expect(said.EXECUTIVE_SUMMARY).toBe(
      'This week the team worked with Ecobank, ADB and Keta Savings. ' +
        'The OnboardStudio contract with Keta Savings was signed, a new Cloud9 opportunity was ' +
        'opened with ADB, a demo was given to Ecobank and a proposal was sent to ADB. ' +
        'Next steps with Ecobank remain outstanding. The Riskflow POC with Keta Savings is at risk.',
    );
    expect(said.ACHIEVEMENTS).toBe(
      [
        'Signed the OnboardStudio contract with Keta Savings.',
        'Opened a new Cloud9 opportunity with ADB.',
        'Moved the CreditStudio opportunity with Ecobank to Demo.',
        'Gave a demo of CreditStudio to Ecobank.',
        'Sent a proposal to ADB.',
      ].join('\n'),
    );
    expect(said.OUTSTANDING).toBe(
      'Ecobank: send the NDA, due 1 December.\nThe Riskflow POC with Keta Savings is at risk.',
    );
    expect(said.PRIORITIES).toBe(
      'Ecobank: send the pricing, by 8 December.\nADB: Quarterly review, by 11 December.',
    );
    expect(said.CONCLUSION).toBe(
      'This week the team progressed work with Ecobank, ADB and Keta Savings, and signed a ' +
        'contract with Keta Savings. Next week the focus turns to the next steps with Ecobank ' +
        'and ADB, and to closing out what remains outstanding.',
    );
  });

  it('say so where nothing was logged, and leave the rest empty', () => {
    const sections = ceoReportSections(contents(), [], { from: '2026-11-01', to: '2026-11-30' });

    expect(sections.map(({ heading, body }) => [heading, body])).toEqual([
      ['Executive Summary', 'No client activity was logged in this period.'],
      ['Key Achievements', null],
      ['Outstanding Matters', null],
      ['Next Week Priorities', null],
      ['Conclusion', null],
    ]);
  });

  it('name the first few of many clients, and how many more', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      activity({ id: String(index), client: { id: String(index), name: `Bank ${String(index)}` } }),
    );
    const [summary] = ceoReportSections(contents({ activities: many }), [], WEEK);

    expect(summary.body).toBe(
      'This week the team worked with Bank 0, Bank 1, Bank 2, Bank 3, Bank 4 and 3 other clients.',
    );
  });
});

describe('filling a draft in again', () => {
  const started = meetingReportSections(
    contents({ activities: [activity(), activity({ client: ADB })] }),
    [],
  );
  const bodies = (sections: ReportSection[]) =>
    Object.fromEntries(sections.map(({ key, body }) => [key, body]));
  const reworded = (words: Record<string, string | null>) =>
    started.map((section) =>
      section.key in words ? { ...section, body: words[section.key] } : section,
    );

  const later = meetingReportSections(
    contents({
      activities: [
        activity({ happenedOn: '2026-12-02' }),
        activity({ client: { id: '3', name: 'GCB' } }),
      ],
    }),
    [],
  );

  it('changes what its author has not touched, and takes away a client who is gone', () => {
    expect(bodies(filledAgain(started, later))).toEqual({
      OVERVIEW: null,
      CLIENT_1: 'A call was held on 2 December.',
      CLIENT_3: 'A call was held on 1 December.',
      ACHIEVEMENTS: null,
      SUMMARY: null,
    });
  });

  it('keeps their own words, a client’s who is gone included, and one they emptied', () => {
    const current = reworded({ OVERVIEW: 'Mine.', CLIENT_1: null, CLIENT_2: 'ADB, reworded.' });
    const again = filledAgain(current, later);

    expect(again.map(({ key, body }) => [key, body])).toEqual([
      ['OVERVIEW', 'Mine.'],
      ['CLIENT_1', null],
      ['CLIENT_3', 'A call was held on 1 December.'],
      ['CLIENT_2', 'ADB, reworded.'],
      ['ACHIEVEMENTS', null],
      ['SUMMARY', null],
    ]);
    /* And again after that. */
    expect(bodies(filledAgain(again, later))).toEqual(bodies(again));
  });

  it('leaves a report started under other headings as it is', () => {
    const older = [{ key: 'PROGRESS', heading: 'Progress and wins', body: 'Signed ADB.' }];

    expect(filledAgain(older, later)).toEqual(older);
  });
});
