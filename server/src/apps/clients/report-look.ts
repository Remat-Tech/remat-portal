/**
 * How the two downloaded reports look, in points, as measured from the samples the user gave on 8
 * December 2026. The PDF and the Word document both read it, so the two match.
 *
 * The letterhead's two pictures and the PDF's fonts are in ./report-assets. The footer's says "©
 * 2026", which is part of the picture: give it a new one each year.
 */

import { readFileSync } from 'node:fs';
import type { Block, ReportDocument } from './report-document.js';

const asset = (name: string): Buffer =>
  readFileSync(new URL(`./report-assets/${name}`, import.meta.url));

export const A4 = { width: 595.28, height: 841.89 } as const;

/** A style of text: its size, the height of its lines, and the space kept before and after. */
export interface TextStyle {
  size: number;
  line: number;
  before: number;
  after: number;
  colour: string;
}

export interface Look {
  margins: { top: number; bottom: number; side: number };
  /** Word's own names. The PDF uses the free fonts drawn to the same widths. */
  fonts: { body: 'Arial' | 'Calibri'; headings: 'Calibri' };
  centred: boolean;
  title: TextStyle;
  /** A line under the title, or a fact on the letterhead. */
  subtitle: TextStyle;
  heading: TextStyle;
  subheading: TextStyle;
  body: TextStyle;
  bullet: TextStyle;
  /** The space after a list, where a heading is next. */
  afterList: number;
}

const BLACK = '000000';
/** How far in a point's words start. */
export const BULLET_INDENT = 18;

export const LOOKS: Record<ReportDocument['look'], Look> = {
  PLAIN: {
    margins: { top: 54, bottom: 62, side: 61.2 },
    fonts: { body: 'Arial', headings: 'Calibri' },
    centred: true,
    title: { size: 18, line: 21, before: 0, after: 6, colour: BLACK },
    subtitle: { size: 10, line: 13, before: 0, after: 2, colour: BLACK },
    heading: { size: 13, line: 16, before: 24, after: 1, colour: '365F91' },
    subheading: { size: 11, line: 14, before: 10, after: 1, colour: '4F81BD' },
    body: { size: 10.5, line: 13.9, before: 0, after: 3, colour: BLACK },
    bullet: { size: 10.5, line: 13.9, before: 0, after: 0.7, colour: BLACK },
    afterList: 3,
  },
  LETTERHEAD: {
    margins: { top: 110, bottom: 92, side: 78 },
    fonts: { body: 'Calibri', headings: 'Calibri' },
    centred: false,
    title: { size: 16, line: 20, before: 0, after: 10, colour: BLACK },
    subtitle: { size: 11, line: 14, before: 0, after: 0, colour: BLACK },
    heading: { size: 13, line: 16, before: 10, after: 6, colour: BLACK },
    subheading: { size: 11, line: 14, before: 8, after: 4, colour: BLACK },
    body: { size: 11, line: 14, before: 0, after: 8, colour: BLACK },
    bullet: { size: 11, line: 14, before: 0, after: 2, colour: BLACK },
    afterList: 17,
  },
};

/**
 * The space after a block. Between two, Word keeps the larger of the one's after and the other's
 * before, not both, and so does the PDF.
 */
export function spaceAfter(look: Look, block: Block, next: Block | undefined): number {
  if (block.kind !== 'bullets') {
    return look[block.kind === 'paragraph' ? 'body' : block.kind].after;
  }

  return next?.kind === 'heading' || next?.kind === 'subheading' ? look.afterList : look.body.after;
}

/** The plain report's footer, centred at the foot of the page. */
export const FOOTER = { size: 8, fromBottom: 37 } as const;
/** The letterhead's page number, above its footer and out to the right. */
export const PAGE_NUMBER = { size: 10, fromBottom: 55, right: 545 } as const;

/** The letterhead: a picture the width of the page at the top, and another at the foot. */
export const LETTERHEAD = {
  header: { png: asset('letterhead-header.png'), height: 84 },
  footer: { png: asset('letterhead-footer.png'), height: 51.16 },
} as const;

/** Carlito is drawn to Calibri's widths, and Liberation Sans to Arial's. Both are free to embed. */
export const PDF_FONTS = {
  Calibri: asset('Carlito-Regular.ttf'),
  'Calibri-Bold': asset('Carlito-Bold.ttf'),
  Arial: asset('LiberationSans-Regular.ttf'),
  'Arial-Bold': asset('LiberationSans-Bold.ttf'),
  'Arial-Italic': asset('LiberationSans-Italic.ttf'),
} as const;
