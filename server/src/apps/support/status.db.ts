/**
 * Moving a request from one status to another, with the history row that says so. #326, Support
 * TDD 5: the only writer of a request's status once it is raised. Who may make the move is the
 * caller's to ask `supportPolicy` first; the graph itself is the database's
 * (`support_ticket_moves_by_the_graph`).
 */

import type { Transaction, Updateable } from 'kysely';
import type { Database } from '../../core/db/index.js';
import type { SupportTicketTable } from '../../core/db/schema.js';
import type { Status } from './request.js';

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
