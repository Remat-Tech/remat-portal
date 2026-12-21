/**
 * A file on a request or on one of its messages. #324, Support SRS SUP 40, SUP 41, SUP 69, TDD 10.
 *
 * What a file is comes from its bytes, never its name (SUP 41), with one exception that only
 * narrows: text has nothing in its bytes to tell a log from a script, so it is taken only under a
 * name that says it is text (the user, 21 December 2026).
 */

import {
  DOCX,
  isPlainText,
  PPTX,
  sniffContentType,
  XLSX,
} from '../../core/storage/content-type.js';
import type { MessageVisibility, RequestParties } from './policy.js';
import { InvalidSupportRequest } from './request.js';

export const PLAIN_TEXT = 'text/plain';

/** What may be attached: images and common documents (SUP 41), and logs. */
export const ACCEPTED_FILE_TYPES = [
  'application/pdf',
  DOCX,
  XLSX,
  PPTX,
  'image/png',
  'image/jpeg',
  PLAIN_TEXT,
] as const;

export type FileType = (typeof ACCEPTED_FILE_TYPES)[number];

/** What a browser is let show rather than save (the user, 21 December 2026). */
const SHOWN_IN_THE_BROWSER: readonly string[] = ['application/pdf', 'image/png', 'image/jpeg'];

export function opensInTheBrowser(contentType: string): boolean {
  return SHOWN_IN_THE_BROWSER.includes(contentType);
}

/** 10 MB a file (SUP 41). The table holds the same number. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** At once, on a new request or on one message (the user, 21 December 2026). */
export const MAX_FILES = 5;

const MAX_NAME_LENGTH = 255;

/** The names text may have. */
const TEXT_NAME = /\.(txt|log|csv)$/i;

/** A file as it arrived: its name, and its bytes. */
export interface SentFile {
  name: string;
  content: Buffer;
}

/** A file that is what it may be. */
export interface CheckedFile extends SentFile {
  contentType: FileType;
}

/** A checked file once its bytes are kept, for its row. */
export interface StoredFile {
  name: string;
  contentType: FileType;
  sizeBytes: number;
  checksumSha256: string;
  storageKey: string;
}

/** A file as the page names it. Its key and checksum stay on the server. */
export interface Attachment {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
}

/** One file to be handed over, with what decides who may have it. */
export interface KeptFile extends Attachment, RequestParties {
  storageKey: string;
  /** Its message's, or PUBLIC where it is on the request itself. */
  visibility: MessageVisibility;
}

/**
 * The files sent, each checked for its name, its size and what its bytes are. All of them before
 * anything is scanned or kept, so one that will not do costs nothing.
 */
export function readFiles(files: readonly SentFile[]): CheckedFile[] {
  if (files.length > MAX_FILES) {
    throw new InvalidSupportRequest(
      'files',
      `Attach up to ${String(MAX_FILES)} files at once. The rest can go in another message.`,
    );
  }

  return files.map(({ name: sent, content }) => {
    const name = readName(sent);

    if (content.byteLength === 0) {
      throw new InvalidSupportRequest('files', `“${name}” is empty. Choose another file.`);
    }
    if (content.byteLength > MAX_FILE_BYTES) {
      throw new SupportFileTooLarge(name);
    }

    const contentType = typeOf(name, content);
    if (contentType === null) {
      throw new SupportFileNotAccepted(name);
    }

    return { name, content, contentType };
  });
}

function typeOf(name: string, content: Buffer): FileType | null {
  const sniffed = sniffContentType(content);
  if (sniffed !== null) {
    return sniffed;
  }

  return TEXT_NAME.test(name) && isPlainText(content) ? PLAIN_TEXT : null;
}

/** The name as a label, never a path: its folders dropped, and nothing in it a screen can't show. */
function readName(sent: string): string {
  const name = (sent.split(/[\\/]/).pop() ?? '').replace(/\p{Cc}/gu, '').trim();

  if (name === '' || name === '.' || name === '..') {
    throw new InvalidSupportRequest('files', 'One of the files has no name. Give it one first.');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new InvalidSupportRequest(
      'files',
      `A file's name can be up to ${String(MAX_NAME_LENGTH)} characters. Shorten ` +
        `“${name.slice(0, 40)}…”.`,
    );
  }

  return name;
}

/* --------------------------------------------------------------------------- refusals */

/** A file that cannot be sent, said beside the files. Nothing it came with was kept. */
class FileRefused extends Error {
  readonly field = 'files';
}

/** Over 10 MB; or, with no name to give, more in all than {@link MAX_FILES} files could be. */
export class SupportFileTooLarge extends FileRefused {
  constructor(name?: string) {
    super(
      name === undefined
        ? 'Those files are too large. Each can be up to 10 MB.'
        : `“${name}” is over 10 MB, the most a file can be. Attach a smaller copy.`,
    );
    this.name = 'SupportFileTooLarge';
  }
}

export class SupportFileNotAccepted extends FileRefused {
  constructor(name: string) {
    super(
      `“${name}” is not a kind of file that can be attached. Attach a PDF, Word, Excel, ` +
        'PowerPoint, PNG or JPG file, or text named .txt, .log or .csv. What a file is, is read ' +
        'from the file itself, so renaming it will not help.',
    );
    this.name = 'SupportFileNotAccepted';
  }
}

export class SupportFileInfected extends FileRefused {
  constructor(name: string) {
    super(
      `The virus scanner refused “${name}”, so nothing was sent. Remove the file and try again. ` +
        'If you believe that is wrong, tell the system administrator.',
    );
    this.name = 'SupportFileInfected';
  }
}

/** Never kept unscanned (the user, 21 December 2026): what they wrote is still on their screen. */
export class SupportFileNotScanned extends FileRefused {
  constructor() {
    super(
      'Files cannot be checked for viruses at the moment, so nothing was sent. Try again in a ' +
        'few minutes, or send it without the files.',
    );
    this.name = 'SupportFileNotScanned';
  }
}
