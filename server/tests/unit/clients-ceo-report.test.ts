import { describe, expect, it } from 'vitest';
import { defaultCeoPeriodOf, moneyInWords, teamOf } from '../../src/apps/clients/ceo-report.js';
import { tallyOf } from '../../src/apps/clients/meeting-report.js';

/** The report to the CEO, with no database. #292. */

const TODAY = '2026-11-27';

describe('the period a new CEO report is offered', () => {
  it('starts the day after the one submitted last', () => {
    expect(defaultCeoPeriodOf('2026-11-10', TODAY)).toEqual({ from: '2026-11-11', to: TODAY });
  });

  it('starts the 1st of the month, for a first one', () => {
    expect(defaultCeoPeriodOf(null, TODAY)).toEqual({ from: '2026-11-01', to: TODAY });
    expect(defaultCeoPeriodOf(null, '2026-11-01')).toEqual({
      from: '2026-11-01',
      to: '2026-11-01',
    });
  });

  it('is today alone where the last one ran to today', () => {
    expect(defaultCeoPeriodOf(TODAY, TODAY)).toEqual({ from: TODAY, to: TODAY });
  });
});

/** So many calls logged and steps overdue, as one person's work or the company's. */
function work(calls: number, overdue: number) {
  return tallyOf({
    activities: Array.from({ length: calls }, (_, index) => ({
      id: String(index),
      happenedOn: '2026-11-03',
      kind: 'CALL' as const,
      client: { id: '1', name: 'Ecobank' },
      deal: null,
      withWhom: null,
      outcome: null,
    })),
    stageMoves: [],
    stepsDone: [],
    stepsOverdue: Array.from({ length: overdue }, (_, index) => ({
      id: String(index),
      description: 'Send the pricing',
      client: { id: '1', name: 'Ecobank' },
      deal: null,
      dueOn: '2026-11-03',
      doneOn: null,
    })),
    pocs: [],
  });
}

describe('the team table', () => {
  /* From what each person logged (the user, 9 December 2026). */
  it('is a row per person who did anything, A to Z, and the company’s totals', () => {
    const figures = teamOf(
      [
        { person: { id: '2', name: 'Kofi Asante' }, tally: work(4, 2) },
        { person: { id: '1', name: 'Ama Mensah' }, tally: work(3, 0) },
        { person: { id: '3', name: 'Esi Boateng' }, tally: work(0, 0) },
      ],
      /* Somebody no longer in clients logged two more. */
      work(9, 2),
    );

    expect(figures.team.map((row) => [row.author.name, row.activities, row.stepsOverdue])).toEqual([
      ['Ama Mensah', 3, 0],
      ['Kofi Asante', 4, 2],
    ]);
    expect(figures.totals).toEqual({
      activities: 9,
      stageMoves: 0,
      stepsDone: 0,
      stepsOverdue: 2,
      pocs: 0,
    });
  });

  it('is empty where nothing was done', () => {
    expect(teamOf([], work(0, 0))).toEqual({
      team: [],
      totals: { activities: 0, stageMoves: 0, stepsDone: 0, stepsOverdue: 0, pocs: 0 },
    });
  });
});

describe('money in words', () => {
  it('is minor units in its own currency, two places', () => {
    expect(moneyInWords({ amountMinor: 125_000_000, currency: 'GHS' })).toBe('GHS 1,250,000.00');
    expect(moneyInWords({ amountMinor: 5, currency: 'USD' })).toBe('USD 0.05');
  });
});
