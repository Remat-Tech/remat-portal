import { describe, expect, it } from 'vitest';
import type { CeoReportView } from '../../src/apps/clients/ceo-report.js';
import type { MeetingReportView, ReportSection } from '../../src/apps/clients/meeting-report.js';
import {
  ceoReportDocument,
  meetingReportDocument,
  periodInWords,
} from '../../src/apps/clients/report-document.js';
import { reportFile } from '../../src/apps/clients/report-file.js';
import { paragraphsOf, partsOf } from '../support/docx.js';

/**
 * The two reports as downloaded, a PDF or a Word document, with no database. #291, #292, laid out
 * as the samples the user gave on 8 December 2026.
 */

const WEEK = { from: '2026-11-30', to: '2026-12-04' };

const CLIENTS = 'Client and Project Updates';

function aMeetingReport(
  change: Partial<Pick<MeetingReportView, 'period' | 'status' | 'sections' | 'author'>> = {},
): MeetingReportView {
  return {
    author: { id: '40', name: 'Ama Mensah' },
    period: WEEK,
    status: 'SHARED',
    sections: [
      { key: 'OVERVIEW', heading: 'Overview', body: 'A busy week.' },
      { key: 'CLIENT_1', heading: 'Ecobank', body: 'They want a demo.', group: CLIENTS },
      { key: 'CLIENT_2', heading: 'ADB', body: null, group: CLIENTS },
      { key: 'CLIENT_3', heading: 'GCB', body: 'Pricing sent: GH₵ 45,000.', group: CLIENTS },
      {
        key: 'ACHIEVEMENTS',
        heading: 'Key Achievements',
        list: true,
        body: 'Signed Ecobank\n\n- Gave a demo',
      },
      { key: 'SUMMARY', heading: 'Overall Summary', body: null },
    ],
    ...change,
  } as MeetingReportView;
}

const DONE = 'Key Operational Activities';

function aCeoReport(
  change: Partial<Pick<CeoReportView, 'period' | 'status' | 'sections'>> = {},
): CeoReportView {
  return {
    author: { id: '3', name: 'Esi Boateng' },
    period: WEEK,
    status: 'SUBMITTED',
    sections: [
      { key: 'EXECUTIVE_SUMMARY', heading: 'Executive Summary', body: 'A good week.' },
      { key: 'CLIENT_1', heading: 'Ecobank', body: 'They want a demo.', group: DONE },
      { key: 'ACHIEVEMENTS', heading: 'Key Achievements', list: true, body: 'Signed Ecobank' },
      { key: 'OUTSTANDING', heading: 'Outstanding Matters', list: true, body: null },
      { key: 'PRIORITIES', heading: 'Next Week Priorities', list: true, body: 'Close ADB' },
      { key: 'CONCLUSION', heading: 'Conclusion', body: 'On to the next.' },
    ],
    ...change,
  } as CeoReportView;
}

describe('a meeting report’s document', () => {
  it('is the weekly work report: each client under one heading, and what is empty left out', () => {
    expect(meetingReportDocument(aMeetingReport())).toEqual({
      look: 'PLAIN',
      title: 'WEEKLY WORK REPORT',
      subtitles: ['Week Ending 4 December 2026', 'Prepared by Ama Mensah'],
      facts: [],
      blocks: [
        { kind: 'heading', text: 'Overview' },
        { kind: 'paragraph', text: 'A busy week.' },
        { kind: 'heading', text: 'Client and Project Updates' },
        { kind: 'subheading', text: 'Ecobank' },
        { kind: 'paragraph', text: 'They want a demo.' },
        { kind: 'subheading', text: 'GCB' },
        { kind: 'paragraph', text: 'Pricing sent: GH₵ 45,000.' },
        { kind: 'heading', text: 'Key Achievements' },
        { kind: 'bullets', items: ['Signed Ecobank', 'Gave a demo'] },
      ],
      footer: 'Weekly Work Report | December 2026',
      author: 'Ama Mensah',
      fileName: 'meeting-report-ama-mensah-2026-11-30-to-2026-12-04',
    });
  });

  it('is not called weekly where it covers more than a week', () => {
    const month = meetingReportDocument(
      aMeetingReport({ period: { from: '2026-11-01', to: '2026-11-30' } }),
    );

    expect(month.title).toBe('WORK REPORT');
    expect(month.subtitles[0]).toBe('1 – 30 November 2026');
    expect(month.footer).toBe('Work Report | November 2026');

    const sevenDays = aMeetingReport({ period: { from: '2026-11-30', to: '2026-12-06' } });
    expect(meetingReportDocument(sevenDays).title).toBe('WEEKLY WORK REPORT');
    const eight = aMeetingReport({ period: { from: '2026-11-30', to: '2026-12-07' } });
    expect(meetingReportDocument(eight).title).toBe('WORK REPORT');
  });

  /* The user, 9 December 2026: a draft reads as the report it will be. */
  it('does not say whether it is a draft', () => {
    for (const status of ['DRAFT', 'DISCARDED'] as const) {
      expect(meetingReportDocument(aMeetingReport({ status })).subtitles).toEqual([
        'Week Ending 4 December 2026',
        'Prepared by Ama Mensah',
      ]);
      expect(ceoReportDocument(aCeoReport({ status })).facts.map(({ label }) => label)).toEqual([
        'Department',
        'Prepared for',
        'Prepared by',
        'Week',
      ]);
    }
  });

  it('keeps the headings of one started before they changed', () => {
    const sections: ReportSection[] = [
      { key: 'PROGRESS', heading: 'Progress and wins', body: 'Signed ADB.' },
      { key: 'OTHER', heading: 'Anything else', body: null },
    ];

    expect(meetingReportDocument(aMeetingReport({ sections })).blocks).toEqual([
      { kind: 'heading', text: 'Progress and wins' },
      { kind: 'paragraph', text: 'Signed ADB.' },
    ]);
  });

  it('takes a line typed with a dash or a bullet as a point, in among paragraphs', () => {
    const sections = [
      { key: 'OVERVIEW', heading: 'Overview', body: 'This week:\n- one\n• two\nAnd that was it.' },
    ];

    expect(meetingReportDocument(aMeetingReport({ sections })).blocks.slice(1)).toEqual([
      { kind: 'paragraph', text: 'This week:' },
      { kind: 'bullets', items: ['one', 'two'] },
      { kind: 'paragraph', text: 'And that was it.' },
    ]);
  });

  it('says so where nothing is written', () => {
    expect(meetingReportDocument(aMeetingReport({ sections: [] })).blocks).toEqual([
      { kind: 'paragraph', text: 'Nothing is written yet.' },
    ]);
  });

  it('is named for its author, whatever is in their name', () => {
    expect(
      meetingReportDocument(aMeetingReport({ author: { id: '1', name: "Kofi O'Brien-Asante" } }))
        .fileName,
    ).toBe('meeting-report-kofi-o-brien-asante-2026-11-30-to-2026-12-04');
  });
});

describe('a CEO report’s document', () => {
  it('is the weekly report on the letterhead, its headings numbered as they come', () => {
    expect(ceoReportDocument(aCeoReport())).toEqual({
      look: 'LETTERHEAD',
      title: 'WEEKLY REPORT',
      subtitles: [],
      facts: [
        { label: 'Department', value: 'Business Development' },
        { label: 'Prepared for', value: 'Chief Executive' },
        { label: 'Prepared by', value: 'Esi Boateng' },
        { label: 'Week', value: '30 November – 4 December 2026' },
      ],
      blocks: [
        { kind: 'heading', text: '1. Executive Summary' },
        { kind: 'paragraph', text: 'A good week.' },
        { kind: 'heading', text: '2. Key Operational Activities' },
        { kind: 'subheading', text: 'Ecobank' },
        { kind: 'paragraph', text: 'They want a demo.' },
        { kind: 'heading', text: '3. Key Achievements' },
        { kind: 'paragraph', text: 'The major achievements for the week included:' },
        { kind: 'bullets', items: ['Signed Ecobank'] },
        { kind: 'heading', text: '4. Next Week Priorities' },
        { kind: 'paragraph', text: 'The team will focus on:' },
        { kind: 'bullets', items: ['Close ADB'] },
        { kind: 'heading', text: '5. Conclusion' },
        { kind: 'paragraph', text: 'On to the next.' },
      ],
      footer: null,
      author: 'Esi Boateng',
      fileName: 'report-to-the-ceo-esi-boateng-2026-11-30-to-2026-12-04',
    });
  });

  it('is not called weekly where it covers more than a week', () => {
    const month = ceoReportDocument(
      aCeoReport({ period: { from: '2026-11-01', to: '2026-11-30' } }),
    );

    expect(month.title).toBe('REPORT');
    expect(month.facts.slice(3)).toEqual([{ label: 'Period', value: '1 – 30 November 2026' }]);
    expect(month.blocks).toContainEqual({
      kind: 'paragraph',
      text: 'The major achievements for the period included:',
    });
  });
});

describe('a period in words', () => {
  it('says the month and the year once where it can', () => {
    expect(periodInWords({ from: '2026-11-01', to: '2026-11-14' })).toBe('1 – 14 November 2026');
    expect(periodInWords({ from: '2026-10-28', to: '2026-11-14' })).toBe(
      '28 October – 14 November 2026',
    );
    expect(periodInWords({ from: '2026-12-28', to: '2027-01-01' })).toBe(
      '28 December 2026 – 1 January 2027',
    );
    expect(periodInWords({ from: '2026-11-14', to: '2026-11-14' })).toBe('14 November 2026');
  });
});

describe('a report as a PDF', () => {
  it('is drawn on as many pages as its words need', async () => {
    for (const document of [
      meetingReportDocument(aMeetingReport()),
      ceoReportDocument(aCeoReport()),
    ]) {
      const { name, type, bytes } = await reportFile(document, 'pdf');
      expect(name).toBe(`${document.fileName}.pdf`);
      expect(type).toBe('application/pdf');
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(pagesIn(bytes)).toBe(1);

      /* Somebody's own words are never cut. Adding the letterhead and numbers adds no page. */
      const long = { ...document, blocks: Array(3).fill(document.blocks).flat() as never[] };
      const pages = pagesIn((await reportFile(long, 'pdf')).bytes);
      expect(pages).toBeGreaterThan(1);
      expect(pages).toBeLessThan(4);
    }
  });

  it('is drawn with a cedi sign and the letters of Akan in it', async () => {
    const sections = [{ key: 'OVERVIEW', heading: 'Ɛdziban', body: '₵ɛɔ GH₵ 45,000 → “ok” €' }];

    const { bytes } = await reportFile(meetingReportDocument(aMeetingReport({ sections })), 'pdf');
    expect(pagesIn(bytes)).toBe(1);
  });
});

describe('a report as a Word document', () => {
  it('says what the PDF does, under Word’s own headings and bullets', async () => {
    const { name, type, bytes } = await reportFile(meetingReportDocument(aMeetingReport()), 'docx');
    expect(name).toBe('meeting-report-ama-mensah-2026-11-30-to-2026-12-04.docx');
    expect(type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');

    expect(paragraphsOf(bytes)).toEqual([
      'WEEKLY WORK REPORT',
      'Week Ending 4 December 2026',
      'Prepared by Ama Mensah',
      'Overview',
      'A busy week.',
      'Client and Project Updates',
      'Ecobank',
      'They want a demo.',
      'GCB',
      'Pricing sent: GH₵ 45,000.',
      'Key Achievements',
      'Signed Ecobank',
      'Gave a demo',
    ]);

    const parts = partsOf(bytes);
    const body = parts.get('word/document.xml') ?? '';
    expect(body.match(/w:val="Heading1"/g)).toHaveLength(3);
    expect(body.match(/w:val="Heading2"/g)).toHaveLength(2);
    expect(body.match(/<w:numPr>/g)).toHaveLength(2);
    expect(parts.get('word/footer1.xml')).toContain('Weekly Work Report | December 2026');
    expect([...parts.keys()].some((part) => part.startsWith('word/media/'))).toBe(false);
  });

  it('has the letterhead on every page of a CEO report, and the page’s number', async () => {
    const { bytes } = await reportFile(ceoReportDocument(aCeoReport()), 'docx');

    expect(paragraphsOf(bytes)).toContain('2. Key Operational Activities');

    const parts = partsOf(bytes);
    expect([...parts.keys()].filter((part) => part.startsWith('word/media/'))).toHaveLength(2);
    for (const part of ['word/header1.xml', 'word/footer1.xml']) {
      expect(parts.get(part)).toContain('<wp:positionH relativeFrom="page">');
      expect(parts.get(part)).toContain('behindDoc="1"');
    }
    expect(parts.get('word/footer1.xml')).toContain('PAGE');
  });
});

function pagesIn(bytes: Buffer): number {
  return (bytes.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
}
