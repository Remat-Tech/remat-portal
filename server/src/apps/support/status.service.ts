/**
 * Moving a request on from its workspace, and reading its history: its agent's, and any admin's.
 * #328, Support SRS SUP 17 to SUP 22, TDD 3 (StatusService) and TDD 5.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { accessOf } from './access.js';
import { readingAs, supportPolicy } from './policy.js';
import type { NumberedRequest, SupportRequestRepository } from './request.db.js';
import type { RequestPage } from './request.js';
import type { RequestService } from './request.service.js';
import type { SupportRoleRepository } from './role.db.js';
import { isAMove, readMove, SupportBadMove, type StatusChange } from './status.js';
import type { SupportStatusRepository } from './status.db.js';

export class StatusService {
  constructor(
    private readonly guard: Guard,
    private readonly grants: Pick<SupportRoleRepository, 'rolesOf'>,
    private readonly requests: Pick<SupportRequestRepository, 'byNumber'>,
    private readonly statuses: SupportStatusRepository,
    /** For the request as it stands once moved. */
    private readonly pages: Pick<RequestService, 'open'>,
  ) {}

  /**
   * Moves it: `{ toStatus, message?, version }`, the message being what is asked of the employee
   * where it goes to Waiting on Employee. Answers with the request as it now stands.
   */
  async move(actor: Actor, number: string, body: unknown): Promise<RequestPage> {
    const { reading } = await this.theirs(actor, number, 'moveRequest');
    const asked = readMove(body);

    await this.statuses.move(number, asked, actor.employeeId as string, reading, (from) => {
      if (!isAMove(from, asked.toStatus)) {
        throw new SupportBadMove(from, asked.toStatus);
      }
    });

    return this.pages.open(actor, number);
  }

  /** Every move it has made, who made each and when (SUP 21). */
  async history(actor: Actor, number: string): Promise<StatusChange[]> {
    const { request } = await this.theirs(actor, number, 'seeHistory');

    return this.statuses.history(request.id);
  }

  /** The request, once the policy has let the actor at it, and as its agent or an admin. */
  private async theirs(
    actor: Actor,
    number: string,
    action: 'moveRequest' | 'seeHistory',
  ): Promise<{ request: NumberedRequest; reading: 'AGENT' | 'ADMIN' }> {
    const [found, access] = await Promise.all([
      this.requests.byNumber(number),
      accessOf(actor, this.grants),
    ]);

    this.guard.enforce(supportPolicy[action](actor, access, number, found ?? null));

    /* The policy lets through only its agent or an admin, to a request that was found. */
    const request = found as NumberedRequest;

    return { request, reading: readingAs(actor, access, request) as 'AGENT' | 'ADMIN' };
  }
}
