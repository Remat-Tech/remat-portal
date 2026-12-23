/**
 * Raising a request for technical help: everybody's. #319, Support SRS SUP 01 to SUP 06.
 *
 * Raising, and its form, ask `supportPolicy.raiseRequest` first; My requests (#321) asks
 * `supportPolicy.seeOwnRequests`; opening one by its number (#320, #322) asks
 * `supportPolicy.seeRequest`, replying on it `supportPolicy.replyTo`, and writing an internal note
 * on it (#323) `supportPolicy.addNote`. Having one of its files (#324) asks
 * `supportPolicy.openFile`.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import { accessOf } from './access.js';
import type { SupportFiles } from './attachment.files.js';
import { type KeptFile, opensInTheBrowser, type SentFile, type StoredFile } from './attachment.js';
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
  SupportRequestClosed,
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
    private readonly files: SupportFiles,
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
   *
   * With its files, all of them or not at all (#324).
   */
  async raise(actor: Actor, body: unknown, sent: readonly SentFile[]): Promise<RaisedRequest> {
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

    const files = await this.files.check(sent);
    let kept: StoredFile[] = [];

    try {
      const number = await this.requests.raise(
        actor.employeeId as string,
        { ...request, priority },
        async (given) => (kept = await this.files.keep(given, files)),
      );

      return { number, status: 'NEW', requestType: type.name };
    } catch (error) {
      await this.files.discard(kept);
      throw error;
    }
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
    const shown = messagesShownTo(reading);
    const [messages, files] = await Promise.all([
      this.requests.messages(request.id, employeeId, shown),
      this.requests.files(request.id, shown),
    ]);
    const filesOn = (on: string | null) =>
      files
        .filter((one) => one.messageId === on)
        .map(({ id, name, contentType, sizeBytes }) => ({ id, name, contentType, sizeBytes }));

    return {
      number: request.number,
      status: request.status,
      requestType: request.requestType,
      title: request.title,
      description: request.description,
      files: filesOn(null),
      priority: request.priority,
      createdAt: request.createdAt,
      requester: request.requester,
      department: request.department,
      version: request.version,
      priorityCode: request.priorityCode,
      agent: request.agent,
      reading,
      messages: messages.map((one) => ({ ...one, files: filesOn(one.id) })),
    };
  }

  /**
   * Adds a public reply, or an internal note where it says so (#323), and answers with the request
   * as it now stands, so whatever else has changed since the page was opened is shown with it. A
   * message overwrites nothing, so a change does not stop it; only a Closed request does (the user,
   * 21 December 2026). #322. With its files, all of them or not at all (#324).
   */
  async addMessage(
    actor: Actor,
    number: string,
    body: unknown,
    sent: readonly SentFile[],
  ): Promise<RequestPage> {
    const { request, reading, employeeId } = await this.theirs(
      actor,
      number,
      readVisibility(body) === 'INTERNAL' ? 'addNote' : 'replyTo',
    );

    const message = readMessage(body, sent.length > 0);
    /* Asked again as the message goes in, with the request locked. Here so no file is kept first. */
    if (request.status === 'CLOSED') {
      throw new SupportRequestClosed();
    }

    const kept = await this.files.keep(request.number, await this.files.check(sent));

    try {
      await this.requests.addMessage(request.id, employeeId, reading, message, kept);
    } catch (error) {
      await this.files.discard(kept);
      throw error;
    }

    return this.open(actor, number);
  }

  /**
   * A file, to be saved: asked about on every request, so a link in somebody else's hands is no
   * use to them (SUP 69). A short lived signed address where storage mints one, and otherwise, as
   * in development and tests, the bytes. #324.
   */
  async download(
    actor: Actor,
    id: string,
  ): Promise<{ file: KeptFile; url: string } | { file: KeptFile; content: Buffer }> {
    const file = await this.theirFile(actor, id);
    const url = await this.files.linkTo(file);

    return url === undefined ? { file, content: await this.files.read(file) } : { file, url };
  }

  /**
   * A file, to be shown in the browser, under every rule {@link download} has: a PDF or a picture
   * (the user, 21 December 2026). Null for any other, which is downloaded.
   */
  async view(actor: Actor, id: string): Promise<{ file: KeptFile; content: Buffer } | null> {
    const file = await this.theirFile(actor, id);

    return opensInTheBrowser(file.contentType)
      ? { file, content: await this.files.read(file) }
      : null;
  }

  private async theirFile(actor: Actor, id: string): Promise<KeptFile> {
    const [found, access] = await Promise.all([
      /* Ids are digits, as every BIGSERIAL is. */
      /^\d{1,18}$/.test(id) ? this.requests.file(id) : undefined,
      accessOf(actor, this.grants),
    ]);

    this.guard.enforce(supportPolicy.openFile(actor, access, id, found ?? null));

    /* The policy lets through only a file that was found. */
    return found as KeptFile;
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
