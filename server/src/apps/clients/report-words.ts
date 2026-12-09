/**
 * The words a report starts with. #291, #292, the user on 8 December 2026.
 *
 * A meeting report has a paragraph for each client its author worked on, started from what they
 * logged: each call, meeting or demo and what came of it, what its deals did, and its next steps,
 * in the plain, formal sentences of the team's own weekly report.
 * A CEO report is written the same way from the company's pipeline, everybody's work in its
 * period, every section of it, and says nothing of who did what (the user, 9 December 2026). Each
 * is then its author's to reword, and what they have changed is never written over.
 */

import {
  calendarDaysBetween,
  type CalendarDate,
  daysAfter,
  formatDay,
} from '../../core/calendar/time.js';
import type { ActivityKind } from './logged-activity.js';
import {
  CEO_REPORT_GROUPS,
  CEO_REPORT_SECTIONS,
  MAX_SECTION_LENGTH,
  type Period,
  type ReportPoc,
  REPORT_GROUPS,
  REPORT_SECTIONS,
  type ReportActivity,
  type ReportContents,
  type ReportSection,
  type ReportStageMove,
  type ReportStep,
} from './meeting-report.js';
import { HEALTH_NAMES } from './poc.js';
import { STAGE_NAME } from './stage.js';

const CLIENT = 'CLIENT_';

/* ------------------------------------------------------------------ a meeting report's */

/**
 * A meeting report's sections, its clients' paragraphs filled in from what its author logged.
 * `next` is their steps still to come.
 */
export function meetingReportSections(
  contents: ReportContents,
  next: readonly ReportStep[],
): ReportSection[] {
  const [overview, ...rest] = REPORT_SECTIONS.map((section) => ({ ...section, body: null }));

  return [
    overview,
    ...clientUpdates(contents, next).map((update) =>
      filled(`${CLIENT}${update.client.id}`, update.client.name, update.text, {
        group: REPORT_GROUPS.clients,
      }),
    ),
    ...rest,
  ];
}

/**
 * A paragraph for each client something happened with, or was due to: in the order they first came
 * up. One with nothing but steps still to come has nothing to report, and is left out.
 */
export function clientUpdates(
  contents: ReportContents,
  next: readonly ReportStep[],
): { client: { id: string; name: string }; text: string }[] {
  const { activities, stageMoves, stepsDone, stepsOverdue } = contents;
  const clients = new Map(
    [...activities, ...stageMoves, ...stepsDone, ...stepsOverdue].map(({ client }) => [
      client.id,
      client,
    ]),
  );

  return [...clients.values()]
    .map((client) => {
      const its = <One extends { client: { id: string } }>(all: readonly One[]) =>
        all.filter((one) => one.client.id === client.id);

      return {
        client,
        text: [
          ...its(activities).map((activity, index) => activityInWords(activity, index > 0)),
          ...dealsInWords(its(stageMoves)),
          stepsInWords(its(stepsDone), {
            one: (step) => `The step ${step} was completed.`,
            several: (steps) => `The steps ${steps} were completed.`,
          }),
          stepsInWords(its(stepsOverdue), {
            when: (step) => `(due ${dayOfYear(step.dueOn)})`,
            one: (step) => `The step ${step} remains outstanding.`,
            several: (steps) => `The steps ${steps} remain outstanding.`,
          }),
          stepsInWords(its(next), {
            when: (step) => `by ${dayOfYear(step.dueOn)}`,
            one: (step) => `The next step is ${step}.`,
            several: (steps) => `The next steps are ${steps}.`,
          }),
        ]
          .filter((sentence) => sentence !== '')
          .join(' '),
      };
    })
    .filter(({ text }) => text !== '');
}

/**
 * "A demo of CreditStudio was given to Hamza on 3 November. They want a second one." A call or a
 * meeting after something else with the client is a follow-up, as the team writes it.
 */
function activityInWords(activity: ReportActivity, after: boolean): string {
  const outcome = activity.outcome === null ? '' : asSentence(activity.outcome);
  if (activity.kind === 'NOTE') {
    return outcome;
  }

  const { what, product, done, whom } = SAID[activity.kind];
  const sentence =
    (after ? (FOLLOWING[activity.kind] ?? what) : what) +
    (activity.deal === null ? '' : ` ${product} ${activity.deal.product}`) +
    ` ${done}` +
    (activity.withWhom === null ? '' : ` ${whom} ${activity.withWhom.trim()}`) +
    ` on ${dayOfYear(activity.happenedOn)}.`;

  return outcome === '' ? sentence : `${sentence} ${outcome}`;
}

const SAID: Record<
  Exclude<ActivityKind, 'NOTE'>,
  { what: string; product: string; done: string; whom: string }
> = {
  CALL: { what: 'A call', product: 'regarding', done: 'was held', whom: 'with' },
  MEETING: { what: 'A meeting', product: 'regarding', done: 'was held', whom: 'with' },
  DEMO: { what: 'A demo', product: 'of', done: 'was given', whom: 'to' },
  PROPOSAL: { what: 'A proposal', product: 'for', done: 'was sent', whom: 'to' },
  FINANCIALS: { what: 'Financials', product: 'for', done: 'were sent', whom: 'to' },
  REVIEW: { what: 'A review meeting', product: 'regarding', done: 'was held', whom: 'with' },
};

const FOLLOWING: Partial<Record<ActivityKind, string>> = {
  CALL: 'A follow-up call',
  MEETING: 'A follow-up meeting',
  DEMO: 'A further demo',
};

/** What each deal did over the period, in one go however many times it moved. */
function dealsInWords(moves: readonly ReportStageMove[]): string[] {
  const byDeal = new Map<string, ReportStageMove[]>();
  for (const move of moves) {
    byDeal.set(move.deal.id, [...(byDeal.get(move.deal.id) ?? []), move]);
  }

  return [...byDeal.values()].map((its) => {
    const first = its[0];
    const last = its[its.length - 1];
    const { product } = last.deal;
    const now = STAGE_NAME[last.to];

    if (last.outcome === 'LOST') {
      return `The ${product} opportunity was lost at the ${now} stage.`;
    }
    if (last.outcome === 'EXITED') {
      return `The ${product} POC ended without the client going ahead.`;
    }
    /* Won in the period, and not only moved on since. */
    if (its.some((move) => move.to === 'CLOSE')) {
      return (
        `The ${product} contract was signed` +
        (last.to === 'CLOSE' ? '.' : `, and the deal has since moved to ${now}.`)
      );
    }
    if (first.from === null) {
      const opened = `A new ${product} opportunity was opened`;
      return last.to === 'DISCOVERY' ? `${opened}.` : `${opened} and has progressed to ${now}.`;
    }

    /* Moved and moved back: it stands where it did. */
    return first.from === last.to
      ? ''
      : `The ${product} opportunity moved from ${STAGE_NAME[first.from]} to ${now}.`;
  });
}

/**
 * Steps in a sentence: "The next step is to send the pricing by 14 December." A step written as
 * something to do, as most are, reads on from "to"; anything else is quoted as it was typed.
 */
function stepsInWords(
  which: readonly ReportStep[],
  said: {
    when?: (step: ReportStep) => string;
    one: (step: string) => string;
    several: (steps: string) => string;
  },
): string {
  const each = which.map((step) => {
    const { words, toDo } = stepSaid(step);
    const asTodo = toDo ? `to ${words}` : `“${words}”`;
    return said.when === undefined ? asTodo : `${asTodo} ${said.when(step)}`;
  });

  if (each.length === 0) {
    return '';
  }
  return each.length === 1 ? said.one(each[0]) : said.several(inAList(each));
}

/** A step's words on one line, and whether they are something to do, its first word then small. */
function stepSaid(step: ReportStep): { words: string; toDo: boolean } {
  const words = oneLine(step.description).replace(/[.;]+$/, '');
  const verb = /^(\S+)(.*)$/.exec(words);

  return verb !== null && TO_DO.has(verb[1].toLowerCase())
    ? { words: `${verb[1].toLowerCase()}${verb[2]}`, toDo: true }
    : { words, toDo: false };
}

/** The words a step usually starts with, as something to do. */
const TO_DO = new Set(
  (
    'agree arrange ask begin book call chase check close collect complete confirm contact ' +
    'coordinate deliver demo discuss do draft email escalate finalise finalize find follow get ' +
    'give hold install introduce invite meet negotiate obtain organise organize phone plan ' +
    'prepare present propose provide reach remind request resolve review run schedule send set ' +
    'share sign start submit train update visit write'
  ).split(' '),
);

/** "one, two and three". */
function inAList(items: readonly string[]): string {
  return items.length === 1
    ? items[0]
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/* ---------------------------------------------------------------------- a CEO report's */

/**
 * A CEO report's sections, every one filled in from the company's pipeline in its period: a
 * summary, a paragraph for each client, the achievements, what is outstanding, the steps due in
 * the week after it, and a conclusion. `next` is everybody's steps still to come.
 */
export function ceoReportSections(
  contents: ReportContents,
  next: readonly ReportStep[],
  period: Period,
): ReportSection[] {
  const week = calendarDaysBetween(period.from, period.to) <= 7;
  const was = whatHappened(contents);
  const soon = next.filter((step) => step.dueOn <= daysAfter(period.to, 7));

  const sections: Record<string, string> = {
    EXECUTIVE_SUMMARY: summaryOf(was, contents, week),
    ACHIEVEMENTS: achievementsOf(was).join('\n'),
    OUTSTANDING: outstandingOf(contents).join('\n'),
    PRIORITIES: soon.map((step) => `${pointOf(step)}, by ${dayOfYear(step.dueOn)}.`).join('\n'),
    CONCLUSION: conclusionOf(was, contents, soon, week),
  };
  const [summary, ...rest] = CEO_REPORT_SECTIONS.map((section) => ({
    ...section,
    ...startingAs(sections[section.key] ?? ''),
  }));

  return [
    summary,
    ...clientUpdates(contents, next).map((update) =>
      filled(`${CLIENT}${update.client.id}`, update.client.name, update.text, {
        group: CEO_REPORT_GROUPS.clients,
      }),
    ),
    ...rest,
  ];
}

/** What came of the period, each deal and client once: what the summary and the lists are made of. */
interface Happened {
  /** Every client anything was logged with or moved for, as they came up. */
  clients: string[];
  signed: { product: string; client: string }[];
  opened: { product: string; client: string }[];
  /** Moved on, and neither opened nor signed in the period. */
  moved: { product: string; client: string; to: string }[];
  demos: { product: string | null; client: string }[];
  proposals: { product: string | null; client: string }[];
}

function whatHappened({ activities, stageMoves }: ReportContents): Happened {
  const clients = new Set<string>();
  for (const one of [...activities, ...stageMoves]) {
    clients.add(one.client.name);
  }

  const byDeal = new Map<string, ReportStageMove[]>();
  for (const move of stageMoves) {
    byDeal.set(move.deal.id, [...(byDeal.get(move.deal.id) ?? []), move]);
  }

  const happened: Happened = {
    clients: [...clients],
    signed: [],
    opened: [],
    moved: [],
    demos: [],
    proposals: [],
  };
  for (const its of byDeal.values()) {
    const first = its[0];
    const last = its[its.length - 1];
    const deal = { product: last.deal.product, client: last.client.name };

    if (last.outcome === 'LOST' || last.outcome === 'EXITED') {
      continue;
    }
    if (its.some((move) => move.to === 'CLOSE')) {
      happened.signed.push(deal);
    } else if (first.from === null) {
      happened.opened.push(deal);
    } else if (first.from !== last.to) {
      happened.moved.push({ ...deal, to: STAGE_NAME[last.to] });
    }
  }

  /* One a client, whatever it was of: a demo of one product and of another are both a demo. */
  const once = (kind: string) => {
    const seen = new Map<string, { product: string | null; client: string }>();
    for (const one of activities.filter((activity) => activity.kind === kind)) {
      const had = seen.get(one.client.id);
      const product = one.deal?.product ?? null;
      seen.set(one.client.id, {
        client: one.client.name,
        product: had === undefined || had.product === product ? product : null,
      });
    }
    return [...seen.values()];
  };
  happened.demos = once('DEMO');
  happened.proposals = once('PROPOSAL');

  return happened;
}

/** "Signed the CreditStudio contract with Keta Savings.", as the team lists what it achieved. */
function achievementsOf(was: Happened): string[] {
  const of = (product: string | null) => (product === null ? '' : ` of ${product}`);
  const forProduct = (product: string | null) => (product === null ? '' : ` for ${product}`);

  return [
    ...was.signed.map(({ product, client }) => `Signed the ${product} contract with ${client}.`),
    ...was.opened.map(
      ({ product, client }) => `Opened a new ${product} opportunity with ${client}.`,
    ),
    ...was.moved.map(
      ({ product, client, to }) => `Moved the ${product} opportunity with ${client} to ${to}.`,
    ),
    ...was.demos.map(({ product, client }) => `Gave a demo${of(product)} to ${client}.`),
    ...was.proposals.map(
      ({ product, client }) => `Sent a proposal${forProduct(product)} to ${client}.`,
    ),
  ];
}

/** Steps past due at the period's end, and POCs not on track. */
function outstandingOf({ stepsOverdue, pocs }: ReportContents): string[] {
  return [
    ...stepsOverdue.map((step) => `${pointOf(step)}, due ${dayOfYear(step.dueOn)}.`),
    ...pocs
      .filter((poc) => poc.ended === null && poc.healthAtEnd !== 'ON_TRACK')
      .map((poc) => `The ${poc.line} POC with ${poc.client.name} is ${healthOf(poc)}.`),
  ];
}

/** "Volta Crest Bank: book the second demo". */
function pointOf(step: ReportStep): string {
  return `${step.client.name}: ${stepSaid(step).words}`;
}

function healthOf(poc: ReportPoc): string {
  return HEALTH_NAMES[poc.healthAtEnd].toLowerCase();
}

/** What the period came to, in a paragraph. */
function summaryOf(was: Happened, contents: ReportContents, week: boolean): string {
  if (was.clients.length === 0) {
    return `No client activity was logged ${week ? 'this week' : 'in this period'}.`;
  }

  const clauses = [
    plural(
      was.signed,
      ({ product, client }) => `the ${product} contract with ${client} was signed`,
      (all) => `contracts were signed with ${names(all)}`,
    ),
    plural(
      was.opened,
      ({ product, client }) => `a new ${product} opportunity was opened with ${client}`,
      (all) => `new opportunities were opened with ${names(all)}`,
    ),
    plural(
      was.demos,
      ({ client }) => `a demo was given to ${client}`,
      (all) => `demos were given to ${names(all)}`,
    ),
    plural(
      was.proposals,
      ({ client }) => `a proposal was sent to ${client}`,
      (all) => `proposals were sent to ${names(all)}`,
    ),
  ].filter((clause) => clause !== '');

  const late = unique(contents.stepsOverdue.map((step) => step.client.name));
  const risky = contents.pocs.filter((poc) => poc.ended === null && poc.healthAtEnd !== 'ON_TRACK');

  return [
    `${week ? 'This week' : 'In this period'} the team worked with ${clientsIn(was.clients)}.`,
    clauses.length === 0 ? '' : `${capitalised(inAList(clauses))}.`,
    late.length === 0 ? '' : `Next steps with ${clientsIn(late)} remain outstanding.`,
    risky.length === 0
      ? ''
      : `${capitalised(
          inAList(
            risky.map((poc) => `the ${poc.line} POC with ${poc.client.name} is ${healthOf(poc)}`),
          ),
        )}.`,
  ]
    .filter((sentence) => sentence !== '')
    .join(' ');
}

/** Where the period got to, and what comes next. */
function conclusionOf(
  was: Happened,
  contents: ReportContents,
  soon: readonly ReportStep[],
  week: boolean,
): string {
  const next = unique(soon.map((step) => step.client.name));
  const late = contents.stepsOverdue.length > 0;

  return [
    was.clients.length === 0
      ? ''
      : `${week ? 'This week' : 'In this period'} the team progressed work with ${clientsIn(was.clients)}` +
        (was.signed.length === 0
          ? '.'
          : `, and signed ${was.signed.length === 1 ? 'a contract' : 'contracts'} with ${names(was.signed)}.`),
    next.length === 0 && !late
      ? ''
      : `${week ? 'Next week' : 'Next'} the focus turns to ` +
        [
          ...(next.length === 0 ? [] : [`the next steps with ${clientsIn(next)}`]),
          ...(late ? ['closing out what remains outstanding'] : []),
        ].join(', and to ') +
        '.',
  ]
    .filter((sentence) => sentence !== '')
    .join(' ');
}

/** One sentence for one, another for several. */
function plural<One>(
  all: readonly One[],
  one: (it: One) => string,
  several: (all: readonly One[]) => string,
): string {
  return all.length === 0 ? '' : all.length === 1 ? one(all[0]) : several(all);
}

function names(all: readonly { client: string }[]): string {
  return clientsIn(unique(all.map(({ client }) => client)));
}

/** The clients by name, the first few of many, and how many more. */
function clientsIn(clients: readonly string[]): string {
  const SHOWN = 6;
  return clients.length <= SHOWN
    ? inAList(clients)
    : `${clients.slice(0, SHOWN - 1).join(', ')} and ${String(clients.length - SHOWN + 1)} other clients`;
}

function unique(all: readonly string[]): string[] {
  return [...new Set(all)];
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* ----------------------------------------------------------------- filling in, and again */

/**
 * A draft's sections once its figures are saved afresh: what its author has not touched is filled
 * in anew, and what they have is kept word for word, a client's that no longer comes up included.
 * A report started under other headings keeps them, and is not filled in at all.
 */
export function filledAgain(
  current: readonly ReportSection[],
  fresh: readonly ReportSection[],
): ReportSection[] {
  const had = new Map(current.map((section) => [section.key, section]));
  const sameHeadings = fresh.every(
    (section) => section.group !== undefined || had.has(section.key),
  );
  if (!sameHeadings) {
    return [...current];
  }

  const sections = fresh.map((section) => {
    const was = had.get(section.key);
    return was === undefined || !isReworded(was) ? section : { ...section, body: was.body };
  });

  /* Reworded, and not in the figures any more: after the last of its group, or where it stood. */
  for (const [at, section] of current.entries()) {
    const kept = section.body !== null && isReworded(section);
    if (!kept || sections.some(({ key }) => key === section.key)) {
      continue;
    }
    const group = sections.findLastIndex((one) => one.group === section.group);
    sections.splice(group === -1 ? Math.min(at, sections.length) : group + 1, 0, section);
  }

  return sections;
}

/** Whether its author has changed a section from how it was filled in, or written it themselves. */
function isReworded(section: ReportSection): boolean {
  return section.body !== (section.filled ?? null);
}

function filled(
  key: string,
  heading: string,
  text: string,
  more: Pick<ReportSection, 'group'>,
): ReportSection {
  return { key, heading, ...more, ...startingAs(text) };
}

/** The words a section starts as, remembered so that a change to them is known. */
function startingAs(text: string): { body: string | null; filled: string | null } {
  const trimmed = text.trim();
  const fits =
    trimmed.length > MAX_SECTION_LENGTH
      ? `${trimmed.slice(0, MAX_SECTION_LENGTH - 1).trimEnd()}…`
      : trimmed;
  const body = fits === '' ? null : fits;

  return { body, filled: body };
}

/** "3 November": a report is of one period, so the year goes without saying. */
function dayOfYear(day: CalendarDate): string {
  return formatDay(day).replace(/ \d{4}$/, '');
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** As typed, on one line, and closed with a full stop where nothing closes it. */
function asSentence(text: string): string {
  const said = oneLine(text);
  return said === '' || /[.!?…]["'”’)]?$/.test(said) ? said : `${said}.`;
}
