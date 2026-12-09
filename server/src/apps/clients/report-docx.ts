/**
 * A report as a Word document: the same words and look as its PDF (report-look.ts), with Word's own
 * heading styles and bullets, so that it can be worked on.
 */

import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  HorizontalPositionRelativeFrom,
  ImageRun,
  type IParagraphOptions,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  TextRun,
  VerticalPositionRelativeFrom,
} from 'docx';
import type { Block, ReportDocument } from './report-document.js';
import {
  A4,
  BULLET_INDENT,
  FOOTER,
  LETTERHEAD,
  type Look,
  LOOKS,
  PAGE_NUMBER,
  spaceAfter,
  type TextStyle,
} from './report-look.js';

/** Word measures spacing in twentieths of a point, text in halves, and pictures in pixels. */
const twips = (points: number): number => Math.round(points * 20);
const halves = (points: number): number => Math.round(points * 2);
const pixels = (points: number): number => Math.round((points * 96) / 72);
/** And where a picture stands, in English Metric Units. */
const emus = (points: number): number => Math.round(points * 12_700);

const POINTS = 'points';

type Font = Look['fonts']['body'];

export async function renderReportDocx(report: ReportDocument): Promise<Buffer> {
  const look = LOOKS[report.look];

  return Packer.toBuffer(
    new Document({
      title: report.title,
      creator: report.author,
      /* Word's own of today, or it opens in "Compatibility Mode". */
      compatibility: { version: 15 },
      styles: {
        default: {
          document: {
            run: { font: look.fonts.body, size: halves(look.body.size), color: look.body.colour },
          },
          heading1: headingStyle(look.heading, look.fonts.headings),
          heading2: headingStyle(look.subheading, look.fonts.headings),
        },
      },
      numbering: {
        config: [
          {
            reference: POINTS,
            levels: [
              {
                level: 0,
                format: LevelFormat.BULLET,
                text: '•',
                alignment: AlignmentType.LEFT,
                style: {
                  paragraph: {
                    indent: { left: twips(BULLET_INDENT), hanging: twips(BULLET_INDENT) },
                  },
                },
              },
            ],
          },
        ],
      },
      sections: [
        {
          properties: {
            page: {
              size: { width: twips(A4.width), height: twips(A4.height) },
              margin: {
                top: twips(look.margins.top),
                bottom: twips(look.margins.bottom),
                left: twips(look.margins.side),
                right: twips(look.margins.side),
                header: 0,
                footer: twips(
                  report.look === 'LETTERHEAD' ? PAGE_NUMBER.fromBottom - 4 : FOOTER.fromBottom - 4,
                ),
              },
            },
          },
          ...edgesOf(report, look),
          children: [
            ...topOf(report, look),
            ...report.blocks.flatMap((one, at) => drawn(one, look, report.blocks[at + 1])),
          ],
        },
      ],
    }),
  );
}

function topOf(report: ReportDocument, look: Look): Paragraph[] {
  const alignment = look.centred ? AlignmentType.CENTER : AlignmentType.LEFT;

  return [
    new Paragraph({
      alignment,
      spacing: spacingOf(look.title, look.fonts.body),
      children: [new TextRun({ text: report.title, bold: true, size: halves(look.title.size) })],
    }),
    ...report.subtitles.map(
      (line) =>
        new Paragraph({
          alignment,
          spacing: spacingOf(look.subtitle, look.fonts.body),
          children: [new TextRun({ text: line, italics: true, size: halves(look.subtitle.size) })],
        }),
    ),
    ...report.facts.map(
      ({ label, value }) =>
        new Paragraph({
          alignment,
          spacing: spacingOf(look.subtitle, look.fonts.body),
          children: [new TextRun({ text: `${label}: `, bold: true }), new TextRun(value)],
        }),
    ),
  ];
}

function drawn(block: Block, look: Look, next: Block | undefined): Paragraph[] {
  switch (block.kind) {
    case 'heading':
      return [new Paragraph({ text: block.text, heading: HeadingLevel.HEADING_1 })];

    case 'subheading':
      return [new Paragraph({ text: block.text, heading: HeadingLevel.HEADING_2 })];

    case 'paragraph':
      return [
        new Paragraph({
          spacing: spacingOf(look.body, look.fonts.body),
          children: [
            ...(block.lead === undefined
              ? []
              : [new TextRun({ text: `${block.lead} `, bold: true })]),
            new TextRun(block.text),
          ],
        }),
      ];

    case 'bullets':
      return block.items.map(
        (item, index) =>
          new Paragraph({
            numbering: { reference: POINTS, level: 0 },
            spacing: spacingOf(
              index < block.items.length - 1
                ? look.bullet
                : { ...look.bullet, after: spaceAfter(look, block, next) },
              look.fonts.body,
            ),
            children: [new TextRun(item)],
          }),
      );
  }
}

/** The letterhead and the page's number, or the footer. */
function edgesOf(
  report: ReportDocument,
  look: Look,
): { headers?: { default: Header }; footers: { default: Footer } } {
  if (report.look === 'LETTERHEAD') {
    const { header, footer } = LETTERHEAD;

    return {
      headers: {
        default: new Header({ children: [new Paragraph({ children: [picture(header, 0)] })] }),
      },
      footers: {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.RIGHT,
              /* Out past the words, where the letterhead has room for it. */
              indent: { right: twips(A4.width - look.margins.side - PAGE_NUMBER.right) },
              children: [
                picture(footer, A4.height - footer.height),
                new TextRun({ children: [PageNumber.CURRENT], size: halves(PAGE_NUMBER.size) }),
              ],
            }),
          ],
        }),
      },
    };
  }

  return {
    footers: {
      default: new Footer({
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: report.footer ?? '', size: halves(FOOTER.size) })],
          }),
        ],
      }),
    },
  };
}

/** A picture the width of the page, so far down it, behind the words. */
function picture({ png, height }: { png: Buffer; height: number }, top: number): ImageRun {
  return new ImageRun({
    type: 'png',
    data: png,
    transformation: { width: pixels(A4.width), height: pixels(height) },
    altText: { name: 'Letterhead', title: 'Letterhead', description: 'Remat Technologies' },
    floating: {
      horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 },
      verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: emus(top) },
      behindDocument: true,
    },
  });
}

function headingStyle(style: TextStyle, font: Font) {
  return {
    run: {
      font,
      size: halves(style.size),
      bold: true,
      color: style.colour,
    },
    paragraph: { spacing: spacingOf(style, font), keepNext: true },
  };
}

/** The height of a font's own line, to its size. */
const LINE: Record<Font, number> = { Arial: 1.15, Calibri: 1.22 };

/** Its lines as Word counts them: 240 to a line of the font's own height. */
function spacingOf(style: TextStyle, font: Font): IParagraphOptions['spacing'] {
  return {
    before: twips(style.before),
    after: twips(style.after),
    line: Math.round((240 * style.line) / (style.size * LINE[font])),
    lineRule: LineRuleType.AUTO,
  };
}
