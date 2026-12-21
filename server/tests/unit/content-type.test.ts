import { describe, expect, it } from 'vitest';
import {
  DOCX,
  isPlainText,
  PPTX,
  sniffContentType,
  sniffedTypeInWords,
  XLSX,
} from '../../src/core/storage/content-type.js';
import {
  A_DOCX,
  A_JPEG,
  A_PDF,
  A_PLAIN_ZIP,
  A_PNG,
  A_PPTX,
  A_PROGRAM,
  AN_XLSX,
  zip,
} from '../support/sample-files.js';

/**
 * What a file is, read from its bytes. Clients SRS CLI 69, leave NFR SEC 07, #281.
 *
 * Nothing here is told a name or a claimed type: there is no way to, which is the point.
 */

/* #324: text has no signature, so it is told by what it does not hold. */
describe('whether the bytes are plain text', () => {
  it.each([
    ['a log', Buffer.from('09:14\tVPN dropped\r\n09:19\tVPN dropped\r\n')],
    ['text in UTF-8', Buffer.from('Café, ₵40 and 你好')],
    ['text in Windows’ own encoding', Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x94])],
    ['a log as PowerShell writes one', Buffer.from('\ufeffVPN dropped\r\n', 'utf16le')],
    ['the same the other way round', Buffer.from('\ufeffVPN dropped', 'utf16le').swap16()],
    ['a log with colours in it', Buffer.from('\u001b[31mfailed\u001b[0m\n')],
  ])('says so of %s', (_what, content) => {
    expect(isPlainText(content)).toBe(true);
  });

  it.each([
    ['a program', A_PROGRAM],
    ['a zip', A_PLAIN_ZIP],
    ['a picture', A_PNG],
    ['a program marked as UTF-16', Buffer.concat([Buffer.from([0xff, 0xfe]), A_PROGRAM])],
    ['text with a zero byte in it', Buffer.from('VPN\0dropped')],
    ['nothing at all', Buffer.alloc(0)],
  ])('does not say so of %s', (_what, content) => {
    expect(isPlainText(content)).toBe(false);
  });
});

describe('what the bytes say a file is', () => {
  it('reads a PDF, a JPG and a PNG from how they start', () => {
    expect(sniffContentType(A_PDF)).toBe('application/pdf');
    expect(sniffContentType(A_JPEG)).toBe('image/jpeg');
    expect(sniffContentType(A_PNG)).toBe('image/png');
  });

  /* Three zips that start alike: what is inside tells them apart. */
  it('tells a Word document, a workbook and a deck apart by what the zip holds', () => {
    expect(sniffContentType(A_DOCX)).toBe(DOCX);
    expect(sniffContentType(AN_XLSX)).toBe(XLSX);
    expect(sniffContentType(A_PPTX)).toBe(PPTX);
  });

  it('calls a zip that is no Office document nothing', () => {
    expect(sniffContentType(A_PLAIN_ZIP)).toBeNull();
    /* The folders of one, without the list of types every Office file carries. */
    expect(sniffContentType(zip({ 'word/document.xml': '<document/>' }))).toBeNull();
    /* The list, with nothing it recognises beside it. */
    expect(sniffContentType(zip({ '[Content_Types].xml': '<Types/>', 'x/y.xml': '' }))).toBeNull();
  });

  it('calls a program, plain text and nothing at all nothing', () => {
    expect(sniffContentType(A_PROGRAM)).toBeNull();
    expect(sniffContentType(Buffer.from('%PD not quite a PDF'))).toBeNull();
    expect(sniffContentType(Buffer.from('Proposal for ADB'))).toBeNull();
    expect(sniffContentType(Buffer.alloc(0))).toBeNull();
  });

  it('calls a zip cut short, with no directory to read, nothing', () => {
    expect(sniffContentType(A_DOCX.subarray(0, A_DOCX.length - 30))).toBeNull();
    expect(sniffContentType(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBeNull();
  });

  it('reads the start and the directory, so a PDF stays a PDF whatever follows it', () => {
    expect(sniffContentType(Buffer.concat([A_PDF, A_DOCX]))).toBe('application/pdf');
  });

  it('names each type as somebody would', () => {
    expect(
      ['application/pdf', DOCX, XLSX, PPTX, 'image/png', 'image/jpeg'].map((type) =>
        sniffedTypeInWords(type as Parameters<typeof sniffedTypeInWords>[0]),
      ),
    ).toEqual(['PDF', 'DOCX', 'XLSX', 'PPTX', 'PNG', 'JPG']);
  });
});
