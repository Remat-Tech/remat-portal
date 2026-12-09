/**
 * The report to the CEO: a BD manager's, for a period. #292, Clients SRS CLI 83.
 *
 * The same model as a meeting report (#291, the user, 27 November 2026), one level up. Each BD
 * manager drafts their own, one at a time, for a period offered from the day after the last one
 * they submitted, or from the 1st of the month for a first. It holds, as saved:
 *
 * - **the team**: what each person in clients did in the period, from what they logged, and the
 *   company's totals;
 * - **the pipeline as it stands** when the figures are saved: the value recorded per currency,
 *   open deals, clients, deals by stage, and running POCs by health;
 * - **the report itself, in words**, under the headings of the weekly report to management (the
 *   user, 8 December 2026): filled in from the company's pipeline, everybody's work in the
 *   period, and not from the associates' reports or about them (the user, 9 December 2026). The
 *   BD manager's to change.
 *
 * Submitting fixes it and sends it to whoever the organisation names as its Chief Executive. With
 * nobody named, it is not submitted. Nothing is sent but by its author submitting it.
 */

import { type CalendarDate, dayAfter } from '../../core/calendar/time.js';
import type { Person } from './client.js';
import type { Money } from './opportunity.js';
import type { Period, ReportSection, ReportTally } from './meeting-report.js';
import type { PocHealth } from './poc.js';
import type { PastStage } from './stage.js';

export type CeoReportStatus = 'DRAFT' | 'SUBMITTED' | 'DISCARDED';

export interface CeoReport {
  id: string;
  author: Person;
  period: Period;
  status: CeoReportStatus;
  createdAt: Date;
  /** When it was submitted, and to whom, or null while it is a draft. */
  submittedAt: Date | null;
  submittedTo: Person | null;
  /** When its author discarded it, or null. */
  discardedAt: Date | null;
}

/**
 * One person's line of the team table: what they logged in the period. `author` is the name it
 * was saved under, before the table was of everybody's work (the user, 9 December 2026).
 */
export interface TeamRow {
  author: Person;
  activities: number;
  stageMoves: number;
  stepsDone: number;
  stepsOverdue: number;
  pocs: number;
}

export type TeamTotals = Omit<TeamRow, 'author'>;

/** The pipeline as it stood when the figures were saved: the dashboard's own figures. */
export interface CeoPipeline {
  recorded: Money[];
  opportunities: number;
  clients: number;
  /** Open deals with no value recorded, which no total counts (CLI 77). */
  noValue: number;
  stages: { stage: PastStage; opportunities: number; recorded: Money[]; noValue: number }[];
  pocs: Record<PocHealth, number>;
  pocsTotal: number;
}

/** What a CEO report is built from, saved with it so that nothing done later changes it. */
export interface CeoReportFigures {
  team: TeamRow[];
  totals: TeamTotals;
  pipeline: CeoPipeline;
}

/** A report, with its saved figures and sections, and what the reader may do to it. */
export type CeoReportView = CeoReport &
  CeoReportFigures & {
    sections: ReportSection[];
    figuresAt: Date;
    may: {
      /** Update its figures, change its period and sections, discard or submit it. */
      change: boolean;
    };
  };

/** Somebody's own CEO reports, and what starting another would do. A BD manager's. */
export interface MyCeoReports {
  /** Newest first, discarded ones left out. */
  reports: CeoReport[];
  draftId: string | null;
  nextPeriod: Period;
}

/** A period or sections that make no sense, naming the field to fix. */
export class InvalidCeoReport extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'InvalidCeoReport';
    this.field = field;
  }
}

export class CeoReportNotFound extends Error {
  constructor() {
    super('No CEO report matches that. Refresh the page to see the reports as they are now.');
    this.name = 'CeoReportNotFound';
  }
}

/** One draft at a time: the one there is, which the screen opens instead. */
export class CeoReportDraftOpen extends Error {
  readonly draftId: string;

  constructor(draftId: string) {
    super('You have a draft CEO report already. Submit or discard it before starting another.');
    this.name = 'CeoReportDraftOpen';
    this.draftId = draftId;
  }
}

export class CeoReportSubmitted extends Error {
  constructor() {
    super('This report has been submitted to the CEO, so it stays as it was submitted.');
    this.name = 'CeoReportSubmitted';
  }
}

export class CeoReportDiscarded extends Error {
  constructor() {
    super('This draft was discarded, so it stays as it was.');
    this.name = 'CeoReportDiscarded';
  }
}

/** Nobody to send it to (the user, 27 November 2026): it stays a draft. */
export class NoChiefExecutive extends Error {
  constructor() {
    super(
      'Nobody is named as the Chief Executive in the organisation settings. Ask a system ' +
        'administrator to name them, then submit it.',
    );
    this.name = 'NoChiefExecutive';
  }
}

/** The refusal for changing a report that is no longer a draft. */
export function noLongerACeoDraft(status: CeoReportStatus): Error {
  return status === 'DISCARDED' ? new CeoReportDiscarded() : new CeoReportSubmitted();
}

/**
 * The period a new CEO report is offered: from the day after the period of the one its author
 * submitted last, or with none submitted from the 1st of the month; to today. A start after
 * today, where the last one ran to today, is today.
 */
export function defaultCeoPeriodOf(
  lastSubmittedTo: CalendarDate | null,
  today: CalendarDate,
): Period {
  const from = lastSubmittedTo === null ? `${today.slice(0, 8)}01` : dayAfter(lastSubmittedTo);

  return { from: from > today ? today : from, to: today };
}

/**
 * The team table, a row per person who did anything in the period, A to Z, and the company's
 * totals, which count the work of somebody no longer in clients too.
 */
export function teamOf(
  people: readonly { person: Person; tally: ReportTally }[],
  company: ReportTally,
): Pick<CeoReportFigures, 'team' | 'totals'> {
  return {
    team: people
      .map(({ person, tally }) => ({ author: person, ...totalsOf(tally) }))
      .filter((row) => Object.values(totalsOf(row)).some((count) => count > 0))
      .sort((one, other) => one.author.name.localeCompare(other.author.name)),
    totals: totalsOf(company),
  };
}

function totalsOf(tally: ReportTally | TeamRow): TeamTotals {
  return 'activitiesTotal' in tally
    ? {
        activities: tally.activitiesTotal,
        stageMoves: tally.stageMoves,
        stepsDone: tally.stepsDone,
        stepsOverdue: tally.stepsOverdue,
        pocs: tally.pocsTotal,
      }
    : {
        activities: tally.activities,
        stageMoves: tally.stageMoves,
        stepsDone: tally.stepsDone,
        stepsOverdue: tally.stepsOverdue,
        pocs: tally.pocs,
      };
}

/** "GHS 1,250,000.00": minor units in words, one currency, never added to another (CLI 75). */
export function moneyInWords(money: Money): string {
  return `${money.currency} ${(money.amountMinor / 100).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
