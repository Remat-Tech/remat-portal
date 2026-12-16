/**
 * Raising a request for technical help: everybody's. #319, Support SRS SUP 01 to SUP 06.
 *
 * Every method asks `supportPolicy.raiseRequest` first.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { supportPolicy } from './policy.js';
import {
  InvalidSupportRequest,
  type RaisedRequest,
  readNewRequest,
  type RequestForm,
} from './request.js';
import type { SupportRequestRepository } from './request.db.js';
import type { SupportSetupRepository } from './setup.db.js';

export class RequestService {
  constructor(
    private readonly guard: Guard,
    private readonly requests: SupportRequestRepository,
    private readonly lists: Pick<SupportSetupRepository, 'offeredTypes' | 'suggestablePriorities'>,
  ) {}

  /**
   * What the New request form shows: who is asking, from the portal (SUP 02), and the types and
   * priorities on offer now, so a change the admin made a moment ago is there.
   */
  async form(actor: Actor): Promise<RequestForm> {
    this.guard.enforce(supportPolicy.raiseRequest(actor));

    /* The policy has let through only a person. */
    const employeeId = actor.employeeId as string;
    const [requester, types, priorities] = await Promise.all([
      this.requests.requester(employeeId),
      this.lists.offeredTypes(),
      this.lists.suggestablePriorities(),
    ]);

    /* Everybody signed in has a record; one gone since is the portal's fault, not theirs. */
    if (requester === undefined) {
      throw new Error(`Employee ${employeeId} is signed in but has no record.`);
    }

    return { requester, types: types.map(({ id, name }) => ({ id, name })), priorities };
  }

  /**
   * Raises a request as New (SUP 06), from what the form sent: the type, title, description and
   * any priority suggested. Who is asking, their department and their contact details are taken
   * from their record, never from the form (SUP 02, SUP 03).
   *
   * The type must be one offered now, so one retired since the form was opened is refused with a
   * way forward. A priority suggested where the admin has since turned suggesting off is dropped,
   * as the form would not have asked for it.
   */
  async raise(actor: Actor, body: unknown): Promise<RaisedRequest> {
    this.guard.enforce(supportPolicy.raiseRequest(actor));

    const request = readNewRequest(body);
    const [types, priorities] = await Promise.all([
      this.lists.offeredTypes(),
      this.lists.suggestablePriorities(),
    ]);

    const type = types.find((one) => one.id === request.requestTypeId);
    if (type === undefined) {
      throw new InvalidSupportRequest(
        'requestTypeId',
        'That request type is not offered any more. Choose another.',
      );
    }

    let priority = request.priority;
    if (priorities === null) {
      priority = null;
    } else if (priority !== null && !priorities.some((one) => one.code === priority)) {
      throw new InvalidSupportRequest('priority', 'Choose one of the priorities, or none.');
    }

    const number = await this.requests.raise(actor.employeeId as string, {
      ...request,
      priority,
    });

    return { number, status: 'NEW', requestType: type.name };
  }
}
