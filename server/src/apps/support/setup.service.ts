/**
 * Request types, priorities, and whether employees may suggest one, kept by a support admin.
 * #318, Support SRS SUP 50 to SUP 52, TDD 3 (SetupService).
 *
 * Every method asks `supportPolicy.setUp` first, before reading the request or looking anything
 * up, so somebody refused learns nothing from what they sent.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { accessOf } from './access.js';
import { supportPolicy } from './policy.js';
import type { SupportRoleRepository } from './role.db.js';
import {
  isAnId,
  readDirection,
  readMaySuggest,
  readMeaning,
  readTypeName,
  type RequestType,
  SupportPriorityNotFound,
  type SupportSetup,
  SupportTypeNotFound,
} from './setup.js';
import type { SupportSetupRepository } from './setup.db.js';

export class SetupService {
  constructor(
    private readonly guard: Guard,
    private readonly grants: Pick<SupportRoleRepository, 'rolesOf'>,
    private readonly lists: SupportSetupRepository,
  ) {}

  /** The Settings tab: every type, retired ones last, the priorities and the setting. */
  async setup(actor: Actor): Promise<SupportSetup> {
    await this.mustSetUp(actor);

    return this.lists.setup();
  }

  /** Adds a type, at the end of the form. */
  async addType(actor: Actor, body: unknown): Promise<RequestType> {
    await this.mustSetUp(actor);

    return this.lists.addType(actor, readTypeName(body));
  }

  async renameType(actor: Actor, id: string, body: unknown): Promise<SupportSetup> {
    await this.mustSetUp(actor, id);

    const name = readTypeName(body);
    if (!isAnId(id) || !(await this.lists.renameType(actor, id, name))) {
      throw new SupportTypeNotFound();
    }

    return this.lists.setup();
  }

  /** Moves an offered type one place up or down the form. */
  async moveType(actor: Actor, id: string, body: unknown): Promise<SupportSetup> {
    await this.mustSetUp(actor, id);

    const direction = readDirection(body);
    await this.existingType(id);
    await this.lists.moveType(actor, id, direction);

    return this.lists.setup();
  }

  /** Stops offering a type. It stays on every request that used it. */
  async retireType(actor: Actor, id: string): Promise<SupportSetup> {
    await this.mustSetUp(actor, id);

    await this.existingType(id);
    await this.lists.retireType(actor, id);

    return this.lists.setup();
  }

  /** Offers a retired type again, at the end of the form. */
  async restoreType(actor: Actor, id: string): Promise<SupportSetup> {
    await this.mustSetUp(actor, id);

    await this.existingType(id);
    await this.lists.restoreType(actor, id);

    return this.lists.setup();
  }

  /** Rewords what a priority means (SUP 51). Its name and place are fixed. */
  async rewordPriority(actor: Actor, code: string, body: unknown): Promise<SupportSetup> {
    await this.mustSetUp(actor, code);

    const meaning = readMeaning(body);
    if (!(await this.lists.rewordPriority(actor, code, meaning))) {
      throw new SupportPriorityNotFound();
    }

    return this.lists.setup();
  }

  /** Whether employees may suggest a priority when they raise a request (SUP 52). */
  async changeSettings(actor: Actor, body: unknown): Promise<SupportSetup> {
    await this.mustSetUp(actor);

    await this.lists.setMaySuggest(actor, readMaySuggest(body));

    return this.lists.setup();
  }

  private async mustSetUp(actor: Actor, subject: string | null = null): Promise<void> {
    this.guard.enforce(supportPolicy.setUp(actor, await accessOf(actor, this.grants), subject));
  }

  private async existingType(id: string): Promise<RequestType> {
    const type = isAnId(id) ? await this.lists.findType(id) : undefined;

    if (type === undefined) {
      throw new SupportTypeNotFound();
    }

    return type;
  }
}
