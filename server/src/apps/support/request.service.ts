/**
 * Raising a request for technical help: everybody's. #319, Support SRS SUP 01 to SUP 06.
 *
 * Raising, and its form, ask `supportPolicy.raiseRequest` first; reading one back by its number
 * (#320) asks `supportPolicy.seeRequest`; My requests (#321) asks `supportPolicy.seeOwnRequests`.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { messagesShownTo, supportPolicy } from './policy.js';
import {
  InvalidSupportRequest,
  type MyRequests,
  type RaisedRequest,
  readNewRequest,
  type RequestAtAGlance,
  type RequestForm,
} from './request.js';
import type { NumberedRequest, SupportRequestRepository } from './request.db.js';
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

  /**
   * My requests: who is asking, from the portal, and every request they raised, newest first, and
   * none of anybody else's (SUP 64). #321. Read as the requester, so no internal note counts
   * towards an update or an unread message (SUP 68).
   */
  async mine(actor: Actor): Promise<MyRequests> {
    this.guard.enforce(supportPolicy.seeOwnRequests(actor));

    /* The policy has let through only a person. */
    const employeeId = actor.employeeId as string;
    const [requester, requests] = await Promise.all([
      this.requests.requester(employeeId),
      this.requests.mine(employeeId, messagesShownTo('REQUESTER')),
    ]);

    if (requester === undefined) {
      throw new Error(`Employee ${employeeId} is signed in but has no record.`);
    }

    return { requester, requests };
  }

  /**
   * One request by its number, as its confirmation shows it, so that a refresh shows the page again
   * rather than raising it twice (#320). The status is as it stands now (the user, 17 December
   * 2026). Not found for any request that is not the actor's to see, as for one that does not exist
   * (SUP 65).
   */
  async glance(actor: Actor, number: string): Promise<RequestAtAGlance> {
    const found = await this.requests.byNumber(number);

    this.guard.enforce(supportPolicy.seeRequest(actor, number, found?.requesterId ?? null));

    /* The policy lets through only a request that was found. Whose it is stays here. */
    const seen = found as NumberedRequest;

    return { number: seen.number, status: seen.status, requestType: seen.requestType };
  }
}
