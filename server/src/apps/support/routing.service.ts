/**
 * Routing a request to an agent: an admin's, and never the system's to do for them. #326, Support
 * SRS SUP 11 to SUP 13, TDD principle 2 and TDD 3 (RoutingService).
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { currentDate } from '../../core/calendar/time.js';
import { isCurrentOn } from '../../core/organisation/employee/current.js';
import type { EmployeeRepository } from '../../core/organisation/employee/employee.db.js';
import { accessOf } from './access.js';
import { readingAs, supportPolicy } from './policy.js';
import { InvalidSupportRequest } from './request.js';
import type { NumberedRequest, SupportRequestRepository } from './request.db.js';
import type { SupportRoleRepository } from './role.db.js';
import {
  readRouting,
  type RoutedRequest,
  type RoutingChoices,
  SupportAgentCannotTake,
} from './routing.js';
import type { SupportRoutingRepository } from './routing.db.js';
import type { SupportSetupRepository } from './setup.db.js';

export class RoutingService {
  constructor(
    private readonly guard: Guard,
    private readonly grants: Pick<SupportRoleRepository, 'rolesOf'>,
    private readonly requests: Pick<SupportRequestRepository, 'byNumber'>,
    private readonly routing: SupportRoutingRepository,
    private readonly lists: Pick<SupportSetupRepository, 'priorities'>,
    private readonly employees: Pick<EmployeeRepository, 'list' | 'findById'>,
  ) {}

  /** What the panel offers for this request, as it stands now. */
  async choices(actor: Actor, number: string): Promise<RoutingChoices> {
    const { request, mayNote } = await this.toRoute(actor, number);
    const [agents, priorities, everybody] = await Promise.all([
      this.routing.agents(request.requesterId),
      this.lists.priorities(),
      this.employees.list(),
    ]);

    /* A grant outlives somebody's last day until it is ended (#339), and they cannot. */
    const today = currentDate();
    const here = new Set(everybody.filter((one) => isCurrentOn(one, today)).map((one) => one.id));

    return { agents: agents.filter((one) => here.has(one.employeeId)), priorities, mayNote };
  }

  /** Routes it: `{ agentId, priority, note?, version }`. */
  async route(actor: Actor, number: string, body: unknown): Promise<RoutedRequest> {
    const { mayNote } = await this.toRoute(actor, number);
    const routing = readRouting(body);

    if (routing.note !== null && !mayNote) {
      throw new InvalidSupportRequest(
        'note',
        'You raised this request, so you cannot add an internal note to it.',
      );
    }

    const [priorities, agent] = await Promise.all([
      this.lists.priorities(),
      this.employees.findById(routing.agentId),
    ]);
    if (!priorities.some((one) => one.code === routing.priority)) {
      throw new InvalidSupportRequest('priority', 'Choose one of the priorities.');
    }
    if (agent === undefined || !isCurrentOn(agent, currentDate())) {
      throw new SupportAgentCannotTake('They are not at the company now. Choose another agent.');
    }

    /* The policy has let through only a person. */
    return this.routing.route(number, routing, actor.employeeId as string);
  }

  /** The request, once the policy has let the actor route it. */
  private async toRoute(
    actor: Actor,
    number: string,
  ): Promise<{ request: NumberedRequest; mayNote: boolean }> {
    const [found, access] = await Promise.all([
      this.requests.byNumber(number),
      accessOf(actor, this.grants),
    ]);

    this.guard.enforce(supportPolicy.route(actor, access, number, found ?? null));

    /* The policy lets through only a request that was found. */
    const request = found as NumberedRequest;

    return { request, mayNote: readingAs(actor, access, request) !== 'REQUESTER' };
  }
}
