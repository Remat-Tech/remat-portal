/** The queues, once `supportPolicy` has said whose they are. #325, Support TDD 6 and 7. */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { accessOf } from './access.js';
import { supportPolicy } from './policy.js';
import { ALL_PAGE_SIZE, type AllRequests, readAllFilters } from './all.js';
import type { SupportAllRequestsRepository, SupportQueueRepository } from './queue.db.js';
import type { IncomingQueue, QueuedRequest } from './queue.js';
import type { SupportRoleRepository } from './role.db.js';

export class QueueService {
  constructor(
    private readonly guard: Guard,
    private readonly grants: Pick<SupportRoleRepository, 'rolesOf'>,
    private readonly queues: SupportQueueRepository,
    /** #329. Where All requests is mounted. */
    private readonly all?: SupportAllRequestsRepository,
  ) {}

  /**
   * All requests: one page of them, newest first, as the query string narrows them, with how many
   * match and what each filter can be. An admin's. #329.
   */
  async allRequests(actor: Actor, query: Record<string, unknown>): Promise<AllRequests> {
    this.guard.enforce(supportPolicy.seeAllRequests(actor, await accessOf(actor, this.grants)));
    const filters = readAllFilters(query);
    const all = this.all as SupportAllRequestsRepository;

    const [{ requests, total }, choices] = await Promise.all([all.page(filters), all.choices()]);

    return { requests, total, page: filters.page, pageSize: ALL_PAGE_SIZE, choices };
  }

  /** My queue: the requests assigned to this agent, and nobody else's. #327. */
  async mine(actor: Actor): Promise<QueuedRequest[]> {
    this.guard.enforce(supportPolicy.workOwnQueue(actor, await accessOf(actor, this.grants)));

    /* The policy has let through only a person. */
    return this.queues.mine(actor.employeeId as string);
  }

  /** The incoming queue: an admin's (SUP 08 to SUP 10). Counted from what it lists, so they agree. */
  async incoming(actor: Actor): Promise<IncomingQueue> {
    this.guard.enforce(supportPolicy.workIncoming(actor, await accessOf(actor, this.grants)));

    /* Only a person holds a support role. */
    const readerId = actor.employeeId as string;
    const [requests, escalations] = await Promise.all([
      this.queues.incoming(readerId),
      this.queues.escalations(readerId),
    ]);

    return {
      unrouted: requests.length,
      oldestSince: requests.reduce<Date | null>(
        (oldest, one) => (oldest === null || one.waitingSince < oldest ? one.waitingSince : oldest),
        null,
      ),
      returned: requests.filter((one) => one.returned !== null).length,
      escalations,
      requests,
    };
  }
}
