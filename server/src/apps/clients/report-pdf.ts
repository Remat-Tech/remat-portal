/**
 * A report as a PDF: its words on A4, running onto as many pages as they need, with the letterhead
 * or the footer on every one. How it looks is report-look.ts's.
 *
 * The fonts are embedded rather than pdfkit's built-in ones, which have no cedi sign or ɛ and ɔ.
 */

import PDFDocument from 'pdfkit';
import type { Block, ReportDocument } from './report-document.js';
import {
  A4,
  BULLET_INDENT,
  FOOTER,
  LETTERHEAD,
  type Look,
  LOOKS,
  PAGE_NUMBER,
  PDF_FONTS,
  spaceAfter,
  type TextStyle,
} from './report-look.js';

type Doc = PDFKit.PDFDocument;
type Font = keyof typeof PDF_FONTS;

/**
 * What Carlito has and Liberation Sans, the Arial, has not: the cedi sign and the other currencies
 * but the euro, and the letters of Akan and Ewe.
 */
const NOT_IN_ARIAL = /([ƀ-ʯ₠-₫₭-₿]+)/;

/**
 * Letters kept apart, as Word keeps them: Carlito draws "ti" and "tt" as one, which a reader then
 * copies and searches as a single letter. fontkit takes features by name with whether each is
 * wanted; pdfkit's types know only of its list of those that are.
 */
const LETTERS_APART = { liga: false, clig: false } as unknown as PDFKit.Mixins.OpenTypeFeatures[];

export function renderReportPdf(report: ReportDocument): Promise<Buffer> {
  const look = LOOKS[report.look];

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: {
        top: look.margins.top,
        bottom: look.margins.bottom,
        left: look.margins.side,
        right: look.margins.side,
      },
      /* Kept until the end, when how many there are is known and each is given its edges. */
      bufferPages: true,
      info: { Title: report.title, Author: report.author },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);

    for (const [name, file] of Object.entries(PDF_FONTS)) {
      doc.registerFont(name, file);
    }

    drawTop(doc, look, report);
    report.blocks.forEach((block, index) => {
      const before = report.blocks[index - 1] as Block | undefined;
      drawBlock(doc, look, block, {
        kept: before === undefined ? look.subtitle.after : spaceAfter(look, before, block),
        next: report.blocks[index + 1],
      });
    });

    const pages = doc.bufferedPageRange();
    for (let page = pages.start; page < pages.start + pages.count; page += 1) {
      doc.switchToPage(page);
      drawEdges(doc, report, page - pages.start + 1);
    }

    doc.end();
  });
}

function drawTop(doc: Doc, look: Look, report: ReportDocument): void {
  const align = look.centred ? 'center' : 'left';

  write(doc, [{ text: report.title, font: bold(look.fonts.body) }], look.title, { align });
  for (const line of report.subtitles) {
    write(doc, [{ text: line, font: 'Arial-Italic' }], look.subtitle, { align });
  }
  for (const { label, value } of report.facts) {
    write(
      doc,
      [
        { text: `${label}: `, font: bold(look.fonts.body) },
        { text: value, font: look.fonts.body },
      ],
      look.subtitle,
      { align },
    );
  }
}

/** `kept` is the space already left after what is above it. */
function drawBlock(
  doc: Doc,
  look: Look,
  block: Block,
  { kept, next }: { kept: number; next: Block | undefined },
): void {
  const { body, headings } = look.fonts;

  switch (block.kind) {
    case 'heading':
    case 'subheading': {
      const style = look[block.kind];
      const gap = Math.max(0, style.before - kept);
      /* With two lines of what it heads, or on the next page with them. */
      if (doc.y + gap + style.line + look.body.line * 2 > doc.page.maxY()) {
        doc.addPage();
      } else {
        doc.y += gap;
      }
      write(doc, [{ text: block.text, font: bold(headings) }], style);
      return;
    }

    case 'paragraph':
      write(
        doc,
        [
          ...(block.lead === undefined ? [] : [{ text: `${block.lead} `, font: bold(body) }]),
          { text: block.text, font: body },
        ],
        look.body,
      );
      return;

    case 'bullets':
      for (const item of block.items) {
        if (doc.y + look.bullet.line > doc.page.maxY()) {
          doc.addPage();
        }
        const { y } = doc;
        doc.font(body).fontSize(look.bullet.size).fillColor(`#${look.bullet.colour}`);
        doc.text('•', doc.page.margins.left, y, { lineBreak: false });
        doc.y = y;
        write(doc, [{ text: item, font: body }], look.bullet, { indent: BULLET_INDENT });
      }
      doc.y += spaceAfter(look, block, next) - look.bullet.after;
  }
}

/** One paragraph from the top of where the page has got to, in as many fonts as it needs. */
function write(
  doc: Doc,
  parts: readonly { text: string; font: Font }[],
  style: TextStyle,
  { align = 'left', indent = 0 }: { align?: 'left' | 'center'; indent?: number } = {},
): void {
  const runs = parts.flatMap(({ text, font }) =>
    (font.startsWith('Arial') ? text.split(NOT_IN_ARIAL) : [text])
      .map((run, index) => ({ run, font: index % 2 === 1 ? standIn(font) : font }))
      .filter(({ run }) => run !== ''),
  );
  const x = doc.page.margins.left + indent;
  const width = doc.page.width - doc.page.margins.right - x;

  doc.fontSize(style.size).fillColor(`#${style.colour}`);
  runs.forEach(({ run, font }, index) => {
    doc.font(font);
    const options = {
      width,
      align,
      lineGap: style.line - doc.currentLineHeight(true),
      continued: index < runs.length - 1,
      features: LETTERS_APART,
    };
    if (index === 0) {
      doc.text(run, x, doc.y, options);
    } else {
      doc.text(run, options);
    }
  });

  doc.y += style.after;
}

/** The letterhead and the page's number, or the footer. */
function drawEdges(doc: Doc, report: ReportDocument, page: number): void {
  /* Below the margin, where pdfkit would otherwise start another page. */
  doc.page.margins.bottom = 0;
  doc.fillColor('#000000');

  if (report.look === 'LETTERHEAD') {
    const { header, footer } = LETTERHEAD;
    doc.image(header.png, 0, 0, { width: A4.width, height: header.height });
    doc.image(footer.png, 0, A4.height - footer.height, {
      width: A4.width,
      height: footer.height,
    });
    doc.font('Calibri').fontSize(PAGE_NUMBER.size);
    doc.text(String(page), 0, A4.height - PAGE_NUMBER.fromBottom - PAGE_NUMBER.size, {
      width: PAGE_NUMBER.right,
      align: 'right',
    });
  }

  if (report.footer !== null) {
    doc.font('Arial').fontSize(FOOTER.size);
    doc.text(report.footer, 0, A4.height - FOOTER.fromBottom - FOOTER.size, {
      width: A4.width,
      align: 'center',
    });
  }
}

function bold(font: 'Arial' | 'Calibri'): Font {
  return `${font}-Bold`;
}

function standIn(font: Font): Font {
  return font === 'Arial-Bold' ? 'Calibri-Bold' : 'Calibri';
}
