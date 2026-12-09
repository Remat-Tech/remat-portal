/**
 * What a downloaded report says, before it is a PDF or a Word document. #291, #292.
 *
 * Words only, laid out as the two samples the user gave on 8 December 2026: a meeting report as the
 * BD team's "Weekly Work Report", a CEO report as the tech team's "Weekly Report" to management, on
 * the Remat Technologies letterhead. The figures stay on the report's page. They take the place of
 * the "dashboard" design of 25 November 2026.
 *
 * A heading with nothing under it is left out. A draft may be downloaded, and is not marked as one
 * (the user, 9 December 2026): it reads as the report it will be.
 */

import { calendarDaysBetween, type CalendarDate, formatDay } from '../../core/calendar/time.js';
import type { CeoReportView } from './ceo-report.js';
import { type MeetingReportView, type Period, type ReportSection } from './meeting-report.js';

/** One piece of a report, in the order it is read. */
export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'subheading'; text: string }
  /** `lead` is in bold in front of it, on the same line: "Ama Mensah:". */
  | { kind: 'paragraph'; text: string; lead?: string }
  | { kind: 'bullets'; items: string[] };

export interface ReportDocument {
  look: 'PLAIN' | 'LETTERHEAD';
  /** "WEEKLY WORK REPORT". */
  title: string;
  /** In italics under the title, centred. */
  subtitles: string[];
  /** "Department: Business Development", under the title. */
  facts: { label: string; value: string }[];
  blocks: Block[];
  /** At the foot of every page; the letterhead has its own. */
  footer: string | null;
  author: string;
  /** Its name as a file, without the ending. */
  fileName: string;
}

/** A period of up to this many days is a week's report. */
const A_WEEK = 7;

/** A meeting report, as the BD team's "Weekly Work Report". */
export function meetingReportDocument(report: MeetingReportView): ReportDocument {
  const { period, author } = report;
  const weekly = isWeekly(period);
  const name = weekly ? 'Weekly Work Report' : 'Work Report';

  return {
    look: 'PLAIN',
    title: name.toUpperCase(),
    subtitles: [
      weekly ? `Week Ending ${formatDay(period.to)}` : periodInWords(period),
      `Prepared by ${author.name}`,
    ],
    facts: [],
    blocks: blocksOf(report.sections),
    footer: `${name} | ${formatDay(period.to).replace(/^\d+ /, '')}`,
    author: author.name,
    fileName: fileNameOf('meeting-report', report),
  };
}

/** A CEO report, as the weekly report to management, for the letterhead. */
export function ceoReportDocument(report: CeoReportView): ReportDocument {
  const { period, author } = report;
  const weekly = isWeekly(period);

  return {
    look: 'LETTERHEAD',
    title: weekly ? 'WEEKLY REPORT' : 'REPORT',
    subtitles: [],
    facts: [
      { label: 'Department', value: 'Business Development' },
      { label: 'Prepared for', value: 'Chief Executive' },
      { label: 'Prepared by', value: author.name },
      { label: weekly ? 'Week' : 'Period', value: periodInWords(period) },
    ],
    blocks: blocksOf(report.sections, {
      numbered: true,
      leadIns: {
        ACHIEVEMENTS: `The major achievements for the ${weekly ? 'week' : 'period'} included:`,
        OUTSTANDING: 'The following matters remain ongoing or require further action:',
        PRIORITIES: 'The team will focus on:',
      },
    }),
    footer: null,
    author: author.name,
    fileName: fileNameOf('report-to-the-ceo', report),
  };
}

/** The sections as blocks, those with nothing written left out, and a group's heading once. */
function blocksOf(
  sections: readonly ReportSection[],
  { numbered = false, leadIns = {} }: { numbered?: boolean; leadIns?: Record<string, string> } = {},
): Block[] {
  const blocks: Block[] = [];
  let headings = 0;
  let group: string | undefined;

  const heading = (text: string, leadIn: string | undefined) => {
    headings += 1;
    blocks.push({ kind: 'heading', text: numbered ? `${String(headings)}. ${text}` : text });
    if (leadIn !== undefined) {
      blocks.push({ kind: 'paragraph', text: leadIn });
    }
  };

  for (const section of sections) {
    if (section.body === null) {
      continue;
    }

    if (section.group === undefined) {
      heading(section.heading, leadIns[section.key]);
    } else if (section.group !== group) {
      heading(section.group, leadIns[section.group]);
    }
    group = section.group;

    const words = wordsOf(section.body, section.list === true);
    if (section.group === undefined) {
      blocks.push(...words);
    } else {
      blocks.push({ kind: 'subheading', text: section.heading }, ...words);
    }
  }

  return blocks.length === 0 ? [{ kind: 'paragraph', text: 'Nothing is written yet.' }] : blocks;
}

/**
 * What somebody typed, a paragraph a line. A line starting with a dash or a bullet is a point, and
 * in a list every line is.
 */
function wordsOf(body: string, list: boolean): Block[] {
  const blocks: Block[] = [];

  for (const line of body.split(/\r?\n/)) {
    const point = /^\s*[-•*–]\s+(.*)$/.exec(line);
    const text = (point?.[1] ?? line).trim();
    if (text === '') {
      continue;
    }

    const last = blocks[blocks.length - 1];
    if (!list && point === null) {
      blocks.push({ kind: 'paragraph', text });
    } else if (last?.kind === 'bullets') {
      last.items.push(text);
    } else {
      blocks.push({ kind: 'bullets', items: [text] });
    }
  }

  return blocks;
}

function isWeekly({ from, to }: Period): boolean {
  return calendarDaysBetween(from, to) <= A_WEEK;
}

/** "1 – 14 November 2026", "30 November – 4 December 2026", or the one day. */
export function periodInWords({ from, to }: Period): string {
  if (from === to) {
    return formatDay(from);
  }

  /* As much of the first day as the last does not say already. */
  const first = formatDay(from).split(' ');
  const said = sameMonth(from, to) ? 1 : from.slice(0, 4) === to.slice(0, 4) ? 2 : 3;
  return `${first.slice(0, said).join(' ')} – ${formatDay(to)}`;
}

function sameMonth(one: CalendarDate, other: CalendarDate): boolean {
  return one.slice(0, 7) === other.slice(0, 7);
}

/** "meeting-report-ama-mensah-2026-11-30-to-2026-12-04". */
function fileNameOf(what: string, report: { author: { name: string }; period: Period }): string {
  const author = report.author.name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  return `${what}-${author || 'report'}-${report.period.from}-to-${report.period.to}`;
}
