/**
 * A report as a file to save: a PDF or a Word document, whichever is picked (the user, 8 December
 * 2026). Both are drawn from the same {@link ReportDocument}, so they say the same.
 */

import type { ReportDocument } from './report-document.js';
import { renderReportDocx } from './report-docx.js';
import { renderReportPdf } from './report-pdf.js';

export const REPORT_FORMATS = ['pdf', 'docx'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export interface ReportFile {
  name: string;
  /** Its content type. */
  type: string;
  bytes: Buffer;
}

const DRAWN: Record<
  ReportFormat,
  { type: string; render: (report: ReportDocument) => Promise<Buffer> }
> = {
  pdf: { type: 'application/pdf', render: renderReportPdf },
  docx: {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    render: renderReportDocx,
  },
};

export async function reportFile(
  report: ReportDocument,
  format: ReportFormat,
): Promise<ReportFile> {
  const { type, render } = DRAWN[format];

  return { name: `${report.fileName}.${format}`, type, bytes: await render(report) };
}
