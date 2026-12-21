import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import {
  InvalidKey,
  issueKey,
  ObjectNotFound,
  pathOf,
  type Storage,
  type StoredObject,
} from './storage.js';

/** Stores attachments in a directory. NFR SEC 04, NFR SEC 06. */
export class LocalStorage implements Storage {
  readonly #root: string;

  constructor(root: string) {
    // Resolved once so that every later comparison is between absolute paths.
    this.#root = resolve(root);
  }

  async put(content: Buffer, folder?: string): Promise<StoredObject> {
    const key = issueKey(folder);
    const path = this.#pathFor(key);

    await mkdir(dirname(path), { recursive: true });
    // wx fails rather than overwrites. With 256 bits of randomness a collision
    // will not happen, but silently replacing an attachment is bad enough that
    // it is worth being told.
    await writeFile(path, content, { flag: 'wx' });

    return {
      key,
      size: content.byteLength,
      checksumSha256: createHash('sha256').update(content).digest('hex'),
    };
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await readFile(this.#pathFor(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ObjectNotFound(key);
      }
      throw error;
    }
  }

  /** A directory has no address to hand out. The caller sends the bytes itself. */
  async linkTo(key: string): Promise<string | undefined> {
    // Checked even though nothing is opened, so a bad key is refused by every path.
    this.#pathFor(key);

    return undefined;
  }

  async delete(key: string): Promise<void> {
    // force ignores a missing file, which is the idempotence the interface
    // promises.
    await rm(this.#pathFor(key), { force: true });
  }

  /** Maps a key to a path, and refuses anything this storage did not issue. */
  #pathFor(key: string): string {
    const path = resolve(join(this.#root, pathOf(key)));

    if (path !== this.#root && !path.startsWith(this.#root + sep)) {
      throw new InvalidKey();
    }

    return path;
  }
}
