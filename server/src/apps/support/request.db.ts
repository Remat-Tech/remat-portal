/**
 * Database access for raising a request. #319, Support TDD 4.2 and 4.3.
 *
 * The requester's name, department and contact details are read from core's employee and
 * department tables (SRS 1.4), never from what the form sends.
 */

import { type Kysely, sql } from 'kysely';
import type { Database } from '../../core/db/index.js';
import type { Attachment, KeptFile, StoredFile } from './attachment.js';
import type { MessageVisibility, ReadingAs, RequestParties } from './policy.js';
import {
  type ConversationMessage,
  type MyRequest,
  type NewMessage,
  type NewRequest,
  type Requester,
  type RequestPage,
  type Status,
  SupportRequestClosed,
} from './request.js';

/** A request found by its number, with whose it is and who has it, for the policy to ask. */
export interface NumberedRequest
  extends RequestParties, Omit<RequestPage, 'reading' | 'messages' | 'files'> {
  id: string;
}

export class SupportRequestRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /** Who this employee is, as a request names them, or undefined where there is no such record. */
  async requester(employeeId: string): Promise<Requester | undefined> {
    const row = await this.db
      .selectFrom('employee as e')
      .innerJoin('department as d', 'd.id', 'e.department_id')
      .select([
        'e.id',
        'e.first_name',
        'e.last_name',
        'e.work_email',
        'e.work_mobile',
        'd.name as department',
      ])
      .where('e.id', '=', employeeId)
      .executeTakeFirst();

    return row === undefined
      ? undefined
      : {
          employeeId: row.id,
          name: `${row.first_name} ${row.last_name}`,
          department: row.department,
          email: row.work_email,
          phone: row.work_mobile,
        };
  }

  /**
   * Every request this employee raised, newest first, in one query (TDD 7, My requests), with only
   * the messages `shown` lets a requester see counted: the last update and the unread count never
   * know an internal note is there (SUP 68).
   */
  async mine(requesterId: string, shown: readonly MessageVisibility[]): Promise<MyRequest[]> {
    const rows = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_request_type as rt', 'rt.id', 't.request_type_id')
      .innerJoin('support_priority as confirmed', 'confirmed.code', 't.priority')
      .leftJoin('support_priority as suggested', 'suggested.code', 't.priority_suggested')
      .leftJoin('employee as agent', 'agent.id', 't.assigned_agent_id')
      .leftJoin('support_read as r', (join) =>
        join.onRef('r.ticket_id', '=', 't.id').on('r.reader_id', '=', requesterId),
      )
      .select((eb) => [
        't.number',
        't.title',
        'rt.name as request_type',
        't.status',
        't.priority_confirmed',
        'confirmed.label as confirmed_label',
        'suggested.label as suggested_label',
        't.created_at',
        't.resolution',
        'agent.first_name as agent_first_name',
        eb
          .selectFrom('support_message as m')
          .select((inner) => inner.fn.max('m.created_at').as('at'))
          .whereRef('m.ticket_id', '=', 't.id')
          .where('m.visibility', 'in', shown)
          .as('last_message_at'),
        eb
          .selectFrom('support_message as m')
          .select((inner) => inner.fn.countAll<string>().as('n'))
          .whereRef('m.ticket_id', '=', 't.id')
          .where('m.visibility', 'in', shown)
          .where('m.author_id', '<>', requesterId)
          /* Past where they last read; nothing read is a position of 0. */
          .where(sql<boolean>`m.id > coalesce(r.last_message_id, 0)`)
          .as('unread'),
      ])
      .where('t.requester_id', '=', requesterId)
      .orderBy('t.created_at', 'desc')
      .orderBy('t.id', 'desc')
      .execute();

    return rows.map((row) => {
      /* The column's check holds it to the seven (TDD 4.2). */
      const status = row.status as Status;

      return {
        number: row.number,
        title: row.title,
        requestType: row.request_type,
        priority: row.priority_confirmed ? row.confirmed_label : row.suggested_label,
        status,
        createdAt: row.created_at,
        updatedAt: row.last_message_at ?? row.created_at,
        unread: Number(row.unread ?? 0),
        waitingOn: status === 'WAITING_ON_EMPLOYEE' ? row.agent_first_name : null,
        resolution: status === 'RESOLVED' ? row.resolution : null,
      };
    });
  }

  /**
   * The request with this number, as it stands now, or undefined where there is none. Its type is
   * named as the admin names it today, retired or not. #320.
   */
  async byNumber(number: string): Promise<NumberedRequest | undefined> {
    const row = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_request_type as rt', 'rt.id', 't.request_type_id')
      .innerJoin('employee as e', 'e.id', 't.requester_id')
      .innerJoin('support_priority as confirmed', 'confirmed.code', 't.priority')
      .leftJoin('support_priority as suggested', 'suggested.code', 't.priority_suggested')
      .leftJoin('employee as ag', 'ag.id', 't.assigned_agent_id')
      .select([
        't.id',
        't.number',
        't.requester_id',
        't.assigned_agent_id',
        't.status',
        't.title',
        't.description',
        't.priority_confirmed',
        't.created_at',
        't.requester_department',
        't.version',
        't.priority',
        't.priority_suggested',
        'ag.first_name as agent_first_name',
        'ag.last_name as agent_last_name',
        'rt.name as request_type',
        'confirmed.label as confirmed_label',
        'suggested.label as suggested_label',
        'e.first_name',
        'e.last_name',
      ])
      .where('t.number', '=', number)
      .executeTakeFirst();

    return row === undefined
      ? undefined
      : {
          id: row.id,
          number: row.number,
          requesterId: row.requester_id,
          agentId: row.assigned_agent_id,
          /* The column's check holds it to the seven (TDD 4.2). */
          status: row.status as Status,
          requestType: row.request_type,
          title: row.title,
          description: row.description,
          priority: row.priority_confirmed ? row.confirmed_label : row.suggested_label,
          createdAt: row.created_at,
          requester: `${row.first_name} ${row.last_name}`,
          department: row.requester_department,
          version: row.version,
          /* Unconfirmed, it is the one suggested, as Incoming has it. */
          priorityCode:
            row.priority_confirmed || row.priority_suggested !== null ? row.priority : null,
          agent:
            row.agent_first_name === null
              ? null
              : `${row.agent_first_name} ${row.agent_last_name ?? ''}`,
        };
  }

  /**
   * A request's conversation in time order, as this reader sees it: only the messages `shown`
   * lets them see, by the query and not after it (SUP 68). #322, TDD 7. Their files are read by
   * {@link files}.
   */
  async messages(
    ticketId: string,
    readerId: string,
    shown: readonly MessageVisibility[],
  ): Promise<Omit<ConversationMessage, 'files'>[]> {
    const rows = await this.db
      .selectFrom('support_message as m')
      .innerJoin('employee as e', 'e.id', 'm.author_id')
      .leftJoin('support_read as r', (join) =>
        join.onRef('r.ticket_id', '=', 'm.ticket_id').on('r.reader_id', '=', readerId),
      )
      .select([
        'm.id',
        'm.author_id',
        'm.visibility',
        'm.body',
        'm.created_at',
        'e.first_name',
        'e.last_name',
        /* Past where they last read; nothing read is a position of 0. */
        sql<boolean>`m.id > coalesce(r.last_message_id, 0)`.as('unread'),
      ])
      .where('m.ticket_id', '=', ticketId)
      .where('m.visibility', 'in', shown)
      .orderBy('m.id')
      .execute();

    return rows.map((row) => {
      const mine = row.author_id === readerId;
      const internal = row.visibility === 'INTERNAL';

      return {
        id: row.id,
        author: internal ? row.first_name : `${row.first_name} ${row.last_name}`,
        mine,
        internal,
        /* Null where it is files alone (SUP 40). */
        body: row.body ?? '',
        at: row.created_at,
        isNew: row.unread && !mine,
      };
    });
  }

  /**
   * Adds a public reply or an internal note. The request is locked while its status is read, so a
   * message sent as it is being closed is either in before it closes or refused, never added after.
   * Its files' rows go in with it, their bytes being kept already.
   */
  async addMessage(
    ticketId: string,
    authorId: string,
    reading: ReadingAs,
    message: NewMessage,
    files: readonly StoredFile[],
  ): Promise<void> {
    await this.db.transaction().execute(async (on) => {
      const { status } = await on
        .selectFrom('support_ticket')
        .select('status')
        .where('id', '=', ticketId)
        .forUpdate()
        .executeTakeFirstOrThrow();

      if (status === 'CLOSED') {
        throw new SupportRequestClosed();
      }

      const { id } = await on
        .insertInto('support_message')
        .values({
          ticket_id: ticketId,
          author_id: authorId,
          author_as: reading === 'REQUESTER' ? 'EMPLOYEE' : reading,
          visibility: message.visibility,
          body: message.body,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await attach(on, { message_id: id }, authorId, files);
    });
  }

  /**
   * The files on a request, in the order they were sent, each with the message it is on, or null
   * where it came with the request. Only those on messages `shown` lets this reader see, by the
   * query: a file on an internal note is part of the note (SUP 68, TDD 15). #324.
   */
  async files(
    ticketId: string,
    shown: readonly MessageVisibility[],
  ): Promise<(Attachment & { messageId: string | null })[]> {
    const rows = await this.db
      .selectFrom('support_attachment as a')
      .leftJoin('support_message as m', 'm.id', 'a.message_id')
      .select(['a.id', 'a.message_id', 'a.original_filename', 'a.content_type', 'a.size_bytes'])
      .where((eb) =>
        eb.or([
          eb('a.ticket_id', '=', ticketId),
          eb.and([eb('m.ticket_id', '=', ticketId), eb('m.visibility', 'in', shown)]),
        ]),
      )
      .orderBy('a.id')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      messageId: row.message_id,
      name: row.original_filename,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
    }));
  }

  /** One file, with whose request it is on and who has it, for the policy to ask. #324. */
  async file(id: string): Promise<KeptFile | undefined> {
    const row = await this.db
      .selectFrom('support_attachment as a')
      .leftJoin('support_message as m', 'm.id', 'a.message_id')
      .innerJoin('support_ticket as t', (join) =>
        join.on((eb) => eb('t.id', '=', eb.fn.coalesce('a.ticket_id', 'm.ticket_id'))),
      )
      .select([
        'a.id',
        'a.original_filename',
        'a.content_type',
        'a.size_bytes',
        'a.storage_key',
        'm.visibility',
        't.requester_id',
        't.assigned_agent_id',
      ])
      .where('a.id', '=', id)
      .executeTakeFirst();

    return row === undefined
      ? undefined
      : {
          id: row.id,
          name: row.original_filename,
          contentType: row.content_type,
          sizeBytes: Number(row.size_bytes),
          storageKey: row.storage_key,
          /* The column's check holds it to the two (TDD 4.4). */
          visibility: (row.visibility ?? 'PUBLIC') as MessageVisibility,
          requesterId: row.requester_id,
          agentId: row.assigned_agent_id,
        };
  }

  /**
   * Moves on how far this reader has read, to `messageId` or the last message before it that they
   * are shown on this request, and never back: a second tab showing less changes nothing (SUP 42).
   */
  async readUpTo(
    ticketId: string,
    readerId: string,
    messageId: string,
    shown: readonly MessageVisibility[],
  ): Promise<void> {
    const { last } = await this.db
      .selectFrom('support_message')
      .select((eb) => eb.fn.max('id').as('last'))
      .where('ticket_id', '=', ticketId)
      .where('visibility', 'in', shown)
      .where('id', '<=', messageId)
      .executeTakeFirstOrThrow();

    if (last === null) {
      return;
    }

    await this.db
      .insertInto('support_read')
      .values({ ticket_id: ticketId, reader_id: readerId, last_message_id: last })
      .onConflict((on) =>
        on.columns(['ticket_id', 'reader_id']).doUpdateSet({
          last_message_id: sql`greatest(support_read.last_message_id, excluded.last_message_id)`,
        }),
      )
      .execute();
  }

  /**
   * Raises a request as New, with the history row that says who raised it, in one transaction.
   *
   * The department is copied from the requester's record in the same statement, so the request
   * keeps the one they are in as it is raised, whatever happens to it after (SUP 03). The number
   * is the database's (support_ticket_numbered); with no priority suggested, the column's default
   * of Low stands until the admin confirms one (#316).
   *
   * Its files are kept by `keep` once it has its number, which their folder is named after, and
   * before it is committed: with one that cannot be kept there is no request either, and the
   * requester sends it again rather than finding it without its screenshot. #324.
   */
  async raise(
    requesterId: string,
    request: NewRequest,
    keep: (number: string) => Promise<StoredFile[]>,
  ): Promise<string> {
    return this.db.transaction().execute(async (on) => {
      const ticket = await on
        .insertInto('support_ticket')
        .values((eb) => ({
          requester_id: requesterId,
          requester_department: eb
            .selectFrom('employee as e')
            .innerJoin('department as d', 'd.id', 'e.department_id')
            .select('d.name')
            .where('e.id', '=', requesterId),
          request_type_id: request.requestTypeId,
          title: request.title,
          description: request.description,
          priority_suggested: request.priority,
          ...(request.priority === null ? {} : { priority: request.priority }),
        }))
        .returning(['id', 'number'])
        .executeTakeFirstOrThrow();

      /* The requester raised it, as an employee (the user, 16 December 2026). */
      await on
        .insertInto('support_status_change')
        .values({
          ticket_id: ticket.id,
          from_status: null,
          to_status: 'NEW',
          changed_by: requesterId,
          changed_as: 'EMPLOYEE',
        })
        .execute();

      await attach(on, { ticket_id: ticket.id }, requesterId, await keep(ticket.number));

      return ticket.number;
    });
  }
}

/** The rows of files whose bytes are kept, on a request or on one message, never both. #324. */
async function attach(
  on: Kysely<Database>,
  to: { ticket_id: string } | { message_id: string },
  uploadedBy: string,
  files: readonly StoredFile[],
): Promise<void> {
  if (files.length === 0) {
    return;
  }

  await on
    .insertInto('support_attachment')
    .values(
      files.map((file) => ({
        ...to,
        original_filename: file.name,
        storage_key: file.storageKey,
        content_type: file.contentType,
        size_bytes: file.sizeBytes,
        checksum_sha256: file.checksumSha256,
        uploaded_by: uploadedBy,
      })),
    )
    .execute();
}
