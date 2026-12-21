import { createHash } from 'node:crypto';
import {
  issueKey,
  ObjectNotFound,
  pathOf,
  type Storage,
  type StoredObject,
} from '../../src/core/storage/storage.js';

/**
 * `Storage` in a Map. NFR SEC 04.
 *
 * Same contract as `LocalStorage` — issued keys, refused ones, idempotent delete — with
 * nothing on a disk to clean up. ../unit/storage.test.ts is what proves the real driver.
 */
export class InMemoryStorage implements Storage {
  readonly #objects = new Map<string, Buffer>();

  /** What has been written and not deleted, for a test that asserts on the bytes. */
  get size(): number {
    return this.#objects.size;
  }

  /** Every key written and not deleted. */
  keys(): string[] {
    return [...this.#objects.keys()];
  }

  has(key: string): boolean {
    return this.#objects.has(key);
  }

  /** Empties it between tests, the way `TRUNCATE` empties the tables. */
  reset(): void {
    this.#objects.clear();
  }

  put(content: Buffer, folder?: string): Promise<StoredObject> {
    const key = issueKey(folder);

    this.#objects.set(key, Buffer.from(content));

    return Promise.resolve({
      key,
      size: content.byteLength,
      checksumSha256: createHash('sha256').update(content).digest('hex'),
    });
  }

  get(key: string): Promise<Buffer> {
    const content = this.#objects.get(this.#checked(key));

    return content === undefined
      ? Promise.reject(new ObjectNotFound(key))
      : Promise.resolve(content);
  }

  /** A Map has no address to hand out, as a directory has none. The caller sends the bytes. */
  linkTo(key: string): Promise<string | undefined> {
    this.#checked(key);

    return Promise.resolve(undefined);
  }

  delete(key: string): Promise<void> {
    this.#objects.delete(this.#checked(key));

    return Promise.resolve();
  }

  #checked(key: string): string {
    /* Refuses a key no storage issued. */
    pathOf(key);

    return key;
  }
}
