/**
 * The bytes of the files on requests: scanned, kept in the portal's private bucket under
 * `support/{ticket number}/`, and handed back. #324, Support SRS SUP 41, SUP 69, TDD 10.
 *
 * It decides nothing about who: RequestService has asked `supportPolicy` before any of it.
 */

import { type Scanner, ScannerUnavailable } from '../../core/scanning/index.js';
import type { Storage } from '../../core/storage/index.js';
import {
  type CheckedFile,
  readFiles,
  type SentFile,
  type StoredFile,
  SupportFileInfected,
  SupportFileNotScanned,
} from './attachment.js';

export class SupportFiles {
  constructor(
    private readonly storage: Storage,
    private readonly scanner: Scanner,
  ) {}

  /** The files, each what it may be and cleared by the scanner; or a refusal, keeping none. */
  async check(sent: readonly SentFile[]): Promise<CheckedFile[]> {
    const files = readFiles(sent);

    for (const file of files) {
      if (!(await this.isClean(file.content))) {
        throw new SupportFileInfected(file.name);
      }
    }

    return files;
  }

  /** Keeps every file, or, where one cannot be, none of them. */
  async keep(number: string, files: readonly CheckedFile[]): Promise<StoredFile[]> {
    const results = await Promise.allSettled(
      files.map(async ({ name, contentType, content }) => {
        const { key, size, checksumSha256 } = await this.storage.put(content, `support/${number}`);

        return { name, contentType, sizeBytes: size, checksumSha256, storageKey: key };
      }),
    );
    const kept = results.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
    const failed = results.find((one) => one.status === 'rejected');

    if (failed !== undefined) {
      await this.discard(kept);
      throw failed.reason;
    }

    return kept;
  }

  /**
   * Removes bytes whose rows were never written, so nothing is in the bucket that no row names.
   * Never those of a file on a request, which is kept for good (SUP 70). What went wrong before it
   * is the error worth raising, so one here is let go.
   */
  async discard(files: readonly StoredFile[]): Promise<void> {
    await Promise.allSettled(files.map((one) => this.storage.delete(one.storageKey)));
  }

  /** A short lived address straight to the file, saved under its name, where storage has one. */
  linkTo(file: { storageKey: string; name: string }): Promise<string | undefined> {
    return this.storage.linkTo(file.storageKey, file.name);
  }

  read(file: { storageKey: string }): Promise<Buffer> {
    return this.storage.get(file.storageKey);
  }

  private async isClean(content: Buffer): Promise<boolean> {
    try {
      return (await this.scanner.scan(content)).verdict === 'CLEAN';
    } catch (error) {
      throw error instanceof ScannerUnavailable ? new SupportFileNotScanned() : error;
    }
  }
}
