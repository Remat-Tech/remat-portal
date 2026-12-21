/**
 * Raising a request for technical help: everybody's. #319, Support SRS SUP 01 to SUP 06.
 *
 * Raising, and its form, ask `supportPolicy.raiseRequest` first; My requests (#321) asks
 * `supportPolicy.seeOwnRequests`; opening one by its number (#320, #322) asks
 * `supportPolicy.seeRequest`, replying on it `supportPolicy.replyTo`, and writing an internal note
 * on it (#323) `supportPolicy.addNote`.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { accessOf } from './access.js';
import { messagesShownTo, type ReadingAs, readingAs, supportPolicy } from './policy.js';
import {
  InvalidSupportRequest,
  type MyRequests,
  type RaisedRequest,
  readNewRequest,
  readMessage,
  readReadUpTo,
  readVisibility,
  type RequestForm,
  type RequestPage,
} from './request.js';
import type { NumberedRequest, SupportRequestRepository } from './request.db.js';
import type { SupportRoleRepository } from './role.db.js';
import type { SupportSetupRepository } from './setup.db.js';

export class RequestService {
  constructor(
    private readonly guard: Guard,
    private readonly grants: Pick<SupportRoleRepository, 'rolesOf'>,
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
   * One request by its number, with its conversation: for its requester, the agent it is assigned
   * to and an admin (#322). Its confirmation reads it back from here too, so that a refresh shows
   * the page again rather than raising it twice (#320).
   *
   * Not found for any request that is not the actor's to see, as for one that does not exist
   * (SUP 65).
   */
  async open(actor: Actor, number: string): Promise<RequestPage> {
    const { request, reading, employeeId } = await this.theirs(actor, number, 'seeRequest');

    return {
      number: request.number,
      status: request.status,
      requestType: request.requestType,
      title: request.title,
      description: request.description,
      priority: request.priority,
      createdAt: request.createdAt,
      requester: request.requester,
      reading,
      messages: await this.requests.messages(request.id, employeeId, messagesShownTo(reading)),
    };
  }

  /**
   * Adds a public reply, or an internal note where it says so (#323), and answers with the request
   * as it now stands, so whatever else has changed since the page was opened is shown with it. A
   * message overwrites nothing, so a change does not
   * stop it; only a Closed request does (the user, 21 December 2026). #322.
   */
  async addMessage(actor: Actor, number: string, body: unknown): Promise<RequestPage> {
    const { request, reading, employeeId } = await this.theirs(
      actor,
      number,
      readVisibility(body) === 'INTERNAL' ? 'addNote' : 'replyTo',
    );

    await this.requests.addMessage(request.id, employeeId, reading, readMessage(body));

    return this.open(actor, number);
  }

  /** Remembers how far the actor has read a request's conversation (SUP 42). #322. */
  async markRead(actor: Actor, number: string, body: unknown): Promise<void> {
    const { request, reading, employeeId } = await this.theirs(actor, number, 'seeRequest');

    await this.requests.readUpTo(
      request.id,
      employeeId,
      readReadUpTo(body),
      messagesShownTo(reading),
    );
  }

  /** The request with this number, once the policy has let the actor at it, and as what. */
  private async theirs(
    actor: Actor,
    number: string,
    action: 'seeRequest' | 'replyTo' | 'addNote',
  ): Promise<{ request: NumberedRequest; reading: ReadingAs; employeeId: string }> {
    const [found, access] = await Promise.all([
      this.requests.byNumber(number),
      accessOf(actor, this.grants),
    ]);

    this.guard.enforce(supportPolicy[action](actor, access, number, found ?? null));

    /* The policy lets through only a person, and only to a request that was found and is theirs. */
    const request = found as NumberedRequest;

    return {
      request,
      reading: readingAs(actor, access, request) as ReadingAs,
      employeeId: actor.employeeId as string,
    };
  }
}
