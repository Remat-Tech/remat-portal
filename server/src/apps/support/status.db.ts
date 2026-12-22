/**
 * Moving a request from one status to another, with the history row that says so. #326, Support
 * TDD 5: the only writer of a request's status once it is raised. Who may make the move is the
 * caller's to ask `supportPolicy` first; the graph itself is the database's
 * (`support_ticket_moves_by_the_graph`).
 */

import type { Kysely, Transaction, Updateable } from 'kysely';
import type { Database } from '../../core/db/index.js';
import type { SupportTicketTable } from '../../core/db/schema.js';
import type { Status } from './request.js';
import { SupportRequestChanged } from './routing.js';
import { type MoveAsked, STATUS_NAMES, type StatusChange } from './status.js';

/** A request as it stands, locked, so that nobody else changes it until the transaction ends. */
export interface LockedRequest {
  id: string;
  requesterId: string;
  status: Status;
  /** Bumped by the database on every change (SUP 22). */
  version: number;
}

export interface Move {
  to: Status;
  by: string;
  as: 'EMPLOYEE' | 'AGENT' | 'ADMIN';
  /** What else changes with it, such as who has it now. */
  with: Omit<Updateable<SupportTicketTable>, 'status'>;
}

/** Locks a request, so the version read is the one the change is made to. */
export async function lockRequest(
  on: Transaction<Database>,
  number: string,
): Promise<LockedRequest> {
  const row = await on
    .selectFrom('support_ticket')
    .select(['id', 'requester_id', 'status', 'version'])
    .where('number', '=', number)
    .forUpdate()
    .executeTakeFirstOrThrow();

  /* The column's check holds it to the seven (TDD 4.2). */
  return {
    id: row.id,
    requesterId: row.requester_id,
    status: row.status as Status,
    version: row.version,
  };
}

/** Moves a locked request, and writes who moved it, as what and when (SUP 21). */
export async function moveRequest(
  on: Transaction<Database>,
  request: LockedRequest,
  { to, by, as, with: rest }: Move,
): Promise<void> {
  await on
    .updateTable('support_ticket')
    .set({ ...rest, status: to })
    .where('id', '=', request.id)
    .execute();

  await on
    .insertInto('support_status_change')
    .values({
      ticket_id: request.id,
      from_status: request.status,
      to_status: to,
      changed_by: by,
      changed_as: as,
    })
    .execute();
}

/** Database access for moving a request from its page, and for its history. #328. */
export class SupportStatusRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Moves the request from the status it was seen at, as long as nobody has changed it since
   * (SUP 22), with the message asking the employee for something where there is one, all of it or
   * none of it. Whether the move is one to make is asked of `allowed` on the request as it stands,
   * locked.
   */
  async move(
    number: string,
    asked: MoveAsked,
    by: string,
    as: 'AGENT' | 'ADMIN',
    allowed: (from: Status) => void,
  ): Promise<void> {
    await this.db.transaction().execute(async (on) => {
      const request = await lockRequest(on, number);

      if (request.version !== asked.version) {
        throw new SupportRequestChanged(
          `This request changed while you had it open, so nothing was changed. It is ${STATUS_NAMES[request.status]} now.`,
        );
      }
      allowed(request.status);

      await moveRequest(on, request, { to: asked.toStatus, by, as, with: {} });

      if (asked.message !== null) {
        await on
          .insertInto('support_message')
          .values({
            ticket_id: request.id,
            author_id: by,
            author_as: as,
            visibility: 'PUBLIC',
            body: asked.message,
          })
          .execute();
      }
    });
  }

  /** Every move it has made, oldest first, with who made it (SUP 21). */
  async history(ticketId: string): Promise<StatusChange[]> {
    const rows = await this.db
      .selectFrom('support_status_change as sc')
      .leftJoin('employee as e', 'e.id', 'sc.changed_by')
      .select([
        'sc.from_status',
        'sc.to_status',
        'sc.changed_as',
        'sc.changed_at',
        'sc.note',
        'e.first_name',
        'e.last_name',
      ])
      .where('sc.ticket_id', '=', ticketId)
      .orderBy('sc.changed_at')
      .orderBy('sc.id')
      .execute();

    /* The columns' checks hold these to what the types say (TDD 4.3). */
    return rows.map((row) => ({
      from: row.from_status as Status | null,
      to: row.to_status as Status,
      by: row.first_name === null ? null : `${row.first_name} ${row.last_name ?? ''}`,
      as: row.changed_as as StatusChange['as'],
      at: row.changed_at,
      note: row.note,
    }));
  }
}
