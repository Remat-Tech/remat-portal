/** Attachment storage. NFR SEC 04. */

import { randomBytes, randomUUID } from 'node:crypto';

/** What `put` recorded. */
export interface StoredObject {
  /** Opaque handle. */
  key: string;
  size: number;
  /** Lets a later read prove the bytes are the ones that were written. */
  checksumSha256: string;
}

export class ObjectNotFound extends Error {
  constructor(key: string) {
    // The key is not secret to whoever already holds it, but there is no reason
    // to repeat storage detail in an error that may be logged.
    super(`No stored object for key ${key.slice(0, 8)}…`);
    this.name = 'ObjectNotFound';
  }
}

export class InvalidKey extends Error {
  constructor() {
    super('Not a key this storage issued.');
    this.name = 'InvalidKey';
  }
}

export interface Storage {
  /**
   * Writes bytes and issues a key for them. The key is generated here, not
   * supplied by the caller, so that no part of the application can arrange for
   * two attachments to collide.
   *
   * `folder`, where given, is where in the bucket it goes, such as
   * `support/SUP-2026-000123`: support's files are kept by their request (#324).
   * The name in it is still issued here.
   */
  put(content: Buffer, folder?: string): Promise<StoredObject>;

  /** Throws {@link ObjectNotFound} if the key has no object. */
  get(key: string): Promise<Buffer>;

  /**
   * A short lived address the bytes may be fetched from directly, where the driver has one.
   *
   * `undefined` from a driver that cannot mint one, and the caller then reads the bytes and
   * sends them on itself. That is the only thing above this interface that may know the
   * difference, and it knows it as "there is an address or there is not" rather than as which
   * driver is running or where anything lives.
   *
   * It exists because relaying a file through the application costs a second transfer of it.
   * Whoever mints one has already decided the caller may have the file: this is a faster way
   * to hand over bytes that were being handed over anyway, never a way to reach them.
   *
   * `downloadAs`, where given, is the name the browser saves it under, rather than the key.
   * Clients' documents give one (#281); a driver that mints no address ignores it.
   */
  linkTo(key: string, downloadAs?: string): Promise<string | undefined>;

  /**
   * Removes the object. Succeeds whether or not it was there, so the retention
   * job of NFR SEC 06 can run repeatedly without special casing a file somebody
   * already removed.
   */
  delete(key: string): Promise<void>;
}

/**
 * Attachments are capped at MAX_UPLOAD_MB, currently 10, so whole buffers are
 * simpler than streams and cost little. If that cap ever rises to the point
 * where holding a file in memory matters, this is the signature to revisit.
 */
export const KEY_PATTERN = /^[0-9a-f]{64}$/;

/* Names with nothing in them that climbs or roots a path: no dot, no backslash, no colon. */
const FOLDER = '[A-Za-z0-9-]+(?:/[A-Za-z0-9-]+)*';
const FOLDER_PATTERN = new RegExp(`^${FOLDER}$`);
const FOLDER_KEY_PATTERN = new RegExp(`^${FOLDER}/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`);

/**
 * A key nobody could guess: 32 random bytes, or in a folder a random UUID. Not a hash of the
 * content: naming a file after its bytes would let anyone holding a copy of a document confirm it
 * had been uploaded, and would give two people who upload the same certificate the same key.
 */
export function issueKey(folder?: string): string {
  if (folder === undefined) {
    return randomBytes(32).toString('hex');
  }
  if (!FOLDER_PATTERN.test(folder)) {
    throw new InvalidKey();
  }

  return `${folder}/${randomUUID()}`;
}

/**
 * Where a key's object is, under the driver's own root. Refuses anything {@link issueKey} did not
 * issue: a key comes from the database, so it is checked rather than trusted.
 */
export function pathOf(key: string): string {
  if (FOLDER_KEY_PATTERN.test(key)) {
    return key;
  }
  if (!KEY_PATTERN.test(key)) {
    throw new InvalidKey();
  }

  /* Two levels of fan out. A single directory holding every attachment gets slow to list and
     unpleasant to work with once there are thousands. */
  return `${key.slice(0, 2)}/${key.slice(2, 4)}/${key}`;
}
