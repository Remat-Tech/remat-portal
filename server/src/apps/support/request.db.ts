/**
 * Database access for raising a request. #319, Support TDD 4.2 and 4.3.
 *
 * The requester's name, department and contact details are read from core's employee and
 * department tables (SRS 1.4), never from what the form sends.
 */

import type { Kysely } from 'kysely';
import type { Database } from '../../core/db/index.js';
import type { NewRequest, RequestAtAGlance, Requester, Status } from './request.js';

/** A request found by its number, with whose it is, for the policy to ask. */
export interface NumberedRequest extends RequestAtAGlance {
  requesterId: string;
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
   * The request with this number, as it stands now, or undefined where there is none. Its type is
   * named as the admin names it today, retired or not. #320.
   */
  async byNumber(number: string): Promise<NumberedRequest | undefined> {
    const row = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_request_type as rt', 'rt.id', 't.request_type_id')
      .select(['t.number', 't.requester_id', 't.status', 'rt.name as request_type'])
      .where('t.number', '=', number)
      .executeTakeFirst();

    return row === undefined
      ? undefined
      : {
          number: row.number,
          requesterId: row.requester_id,
          /* The column's check holds it to the seven (TDD 4.2). */
          status: row.status as Status,
          requestType: row.request_type,
        };
  }

  /**
   * Raises a request as New, with the history row that says who raised it, in one transaction.
   *
   * The department is copied from the requester's record in the same statement, so the request
   * keeps the one they are in as it is raised, whatever happens to it after (SUP 03). The number
   * is the database's (support_ticket_numbered); with no priority suggested, the column's default
   * of Low stands until the admin confirms one (#316).
   */
  async raise(requesterId: string, request: NewRequest): Promise<string> {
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

      return ticket.number;
    });
  }
}
