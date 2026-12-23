/** Database access for the queues. #325, Support TDD 7. */

import { type Kysely, sql } from 'kysely';
import type { Database } from '../../core/db/index.js';
import { ALL_PAGE_SIZE, type AllChoices, type AllFilters, type ListedRequest } from './all.js';
import type { Attachment } from './attachment.js';
import { messagesShownTo } from './policy.js';
import type { IncomingRequest, QueuedRequest } from './queue.js';
import type { Status } from './request.js';

export class SupportQueueRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Every New request, most urgent first and then longest waiting (SUP 08), in one query, whole:
   * its files and its unread count come with it, so opening one asks for nothing more.
   *
   * An admin's own request is among them, read as its requester reads it: that it was handed back
   * is never said of it, nor shows in how long it has waited (SUP 26), and no internal note on it
   * is counted (SUP 39).
   */
  async incoming(readerId: string): Promise<IncomingRequest[]> {
    const rows = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_request_type as rt', 'rt.id', 't.request_type_id')
      .innerJoin('employee as e', 'e.id', 't.requester_id')
      .innerJoin('support_priority as p', 'p.code', 't.priority')
      .leftJoin('support_read as r', (join) =>
        join.onRef('r.ticket_id', '=', 't.id').on('r.reader_id', '=', readerId),
      )
      .leftJoinLateral(
        (eb) =>
          eb
            .selectFrom('support_routing_event as re')
            .innerJoin('employee as by', 'by.id', 're.by_id')
            .select(['re.at', 're.reason', 'by.first_name', 'by.last_name'])
            .whereRef('re.ticket_id', '=', 't.id')
            .where('re.kind', '=', 'RETURNED')
            .where('t.returned', '=', true)
            .where('t.requester_id', '<>', readerId)
            .orderBy('re.id', 'desc')
            .limit(1)
            .as('back'),
        (join) => join.onTrue(),
      )
      .select((eb) => [
        't.number',
        't.title',
        't.description',
        't.requester_department',
        't.priority_suggested',
        't.priority_confirmed',
        't.priority',
        't.version',
        'e.first_name',
        'e.last_name',
        'rt.name as request_type',
        'p.label as priority_label',
        'back.reason as returned_reason',
        'back.first_name as returned_first_name',
        'back.last_name as returned_last_name',
        sql<Date>`coalesce(back.at, t.created_at)`.as('waiting_since'),
        sql<Attachment[]>`(
          SELECT coalesce(json_agg(json_build_object(
                   'id', a.id::text, 'name', a.original_filename,
                   'contentType', a.content_type, 'sizeBytes', a.size_bytes) ORDER BY a.id), '[]')
            FROM support_attachment a
           WHERE a.ticket_id = t.id)`.as('files'),
        eb
          .selectFrom('support_message as m')
          .select((inner) => inner.fn.countAll<string>().as('n'))
          .whereRef('m.ticket_id', '=', 't.id')
          .where('m.author_id', '<>', readerId)
          .where((inner) =>
            inner.or([
              inner('m.visibility', 'in', messagesShownTo('REQUESTER')),
              inner.and([
                inner('t.requester_id', '<>', readerId),
                inner('m.visibility', 'in', messagesShownTo('ADMIN')),
              ]),
            ]),
          )
          /* Past where they last read; nothing read is a position of 0. */
          .where(sql<boolean>`m.id > coalesce(r.last_message_id, 0)`)
          .as('unread'),
      ])
      .where('t.status', '=', 'NEW')
      .orderBy('p.rank')
      .orderBy('waiting_since')
      .orderBy('t.id')
      .execute();

    return rows.map((row) => {
      /* Unconfirmed, the priority it waits at is the one suggested, or Low where none was. */
      const chosen = row.priority_confirmed || row.priority_suggested !== null;

      return {
        number: row.number,
        title: row.title,
        description: row.description,
        requester: `${row.first_name} ${row.last_name}`,
        department: row.requester_department,
        requestType: row.request_type,
        priority: chosen ? row.priority_label : null,
        priorityCode: chosen ? row.priority : null,
        priorityConfirmed: row.priority_confirmed,
        waitingSince: row.waiting_since,
        returned:
          row.returned_reason === null
            ? null
            : {
                by: `${row.returned_first_name ?? ''} ${row.returned_last_name ?? ''}`,
                reason: row.returned_reason,
              },
        version: row.version,
        files: row.files,
        unread: Number(row.unread ?? 0),
      };
    });
  }

  /**
   * Every request assigned to this agent that is not Closed, most urgent first and then oldest,
   * in one query (TDD 7, My queue). Only theirs: the WHERE is the assignment itself (SUP 64).
   */
  async mine(agentId: string): Promise<QueuedRequest[]> {
    const rows = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_priority as p', 'p.code', 't.priority')
      .leftJoin('support_read as r', (join) =>
        join.onRef('r.ticket_id', '=', 't.id').on('r.reader_id', '=', agentId),
      )
      .select((eb) => [
        't.number',
        't.title',
        't.status',
        'p.label as priority',
        eb
          .selectFrom('support_message as m')
          .select((inner) => inner.fn.countAll<string>().as('n'))
          .whereRef('m.ticket_id', '=', 't.id')
          .where('m.author_id', '<>', agentId)
          /* The agent reads both, so both count (#323). */
          .where('m.visibility', 'in', messagesShownTo('AGENT'))
          /* Past where they last read; nothing read is a position of 0. */
          .where(sql<boolean>`m.id > coalesce(r.last_message_id, 0)`)
          .as('unread'),
      ])
      .where('t.assigned_agent_id', '=', agentId)
      .where('t.status', '<>', 'CLOSED')
      .orderBy('p.rank')
      .orderBy('t.created_at')
      .orderBy('t.id')
      .execute();

    return rows.map((row) => {
      /* The column's check holds it to the seven (TDD 4.2). */
      const status = row.status as Status;
      const unread = Number(row.unread ?? 0);

      return {
        number: row.number,
        title: row.title,
        priority: row.priority,
        status,
        unread,
        needsAction: status === 'ASSIGNED' || status === 'IN_PROGRESS' || unread > 0,
      };
    });
  }

  /**
   * How many escalation requests wait on an admin (SUP 24). Never one on the reader's own request,
   * which its requester is not told of (SUP 26).
   */
  async escalations(readerId: string): Promise<number> {
    const { n } = await this.db
      .selectFrom('support_routing_event as re')
      .innerJoin('support_ticket as t', 't.id', 're.ticket_id')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('re.kind', '=', 'ESCALATION')
      .where('re.handled_at', 'is', null)
      .where('t.requester_id', '<>', readerId)
      .executeTakeFirstOrThrow();

    return Number(n);
  }
}

/** All requests, one page and what the filters can be set to. #329. */
export class SupportAllRequestsRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * One page of every request that matches, newest first, with how many match in all, in one
   * query. Searching reads the number, title, description and requester's name, never a message.
   */
  async page(filters: AllFilters): Promise<{ requests: ListedRequest[]; total: number }> {
    const like = filters.search === null ? null : `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;

    const rows = await this.db
      .selectFrom('support_ticket as t')
      .innerJoin('support_request_type as rt', 'rt.id', 't.request_type_id')
      .innerJoin('employee as e', 'e.id', 't.requester_id')
      .innerJoin('support_priority as confirmed', 'confirmed.code', 't.priority')
      .leftJoin('support_priority as suggested', 'suggested.code', 't.priority_suggested')
      .leftJoin('employee as ag', 'ag.id', 't.assigned_agent_id')
      .select([
        't.number',
        't.title',
        't.status',
        't.priority_confirmed',
        't.requester_department',
        't.created_at',
        't.on_hold_reason',
        't.reopen_count',
        'rt.name as request_type',
        'confirmed.label as confirmed_label',
        'suggested.label as suggested_label',
        'e.first_name',
        'e.last_name',
        'ag.first_name as agent_first_name',
        'ag.last_name as agent_last_name',
        /* New since it was raised or last handed back, for longer than the reminder time: waiting
           since when Incoming says it has. */
        sql<boolean>`t.status = 'NEW' AND coalesce(
          (SELECT max(re.at) FROM support_routing_event re
            WHERE re.ticket_id = t.id AND re.kind = 'RETURNED' AND t.returned),
          t.created_at
        ) < now() - make_interval(mins => (
          SELECT s.unrouted_reminder_minutes FROM support_settings s LIMIT 1))`.as(
          'waiting_too_long',
        ),
        sql<string>`count(*) OVER ()`.as('total'),
      ])
      .$if(filters.status !== null, (q) => q.where('t.status', '=', filters.status as Status))
      .$if(filters.agent === 'none', (q) => q.where('t.assigned_agent_id', 'is', null))
      .$if(filters.agent !== null && filters.agent !== 'none', (q) =>
        q.where('t.assigned_agent_id', '=', filters.agent as string),
      )
      .$if(filters.department !== null, (q) =>
        q.where('t.requester_department', '=', filters.department as string),
      )
      .$if(filters.typeId !== null, (q) =>
        q.where('t.request_type_id', '=', filters.typeId as string),
      )
      /* As the list shows it: confirmed, else suggested. */
      .$if(filters.priority !== null, (q) =>
        q.where(
          sql<string>`CASE WHEN t.priority_confirmed THEN t.priority ELSE t.priority_suggested END`,
          '=',
          filters.priority as string,
        ),
      )
      .$if(filters.from !== null, (q) =>
        q.where('t.created_at', '>=', sql<Date>`${filters.from}::date`),
      )
      .$if(filters.to !== null, (q) =>
        q.where('t.created_at', '<', sql<Date>`${filters.to}::date + 1`),
      )
      .$if(like !== null, (q) =>
        q.where((eb) =>
          eb.or([
            eb('t.number', 'ilike', like as string),
            eb('t.title', 'ilike', like as string),
            eb('t.description', 'ilike', like as string),
            eb(sql<string>`e.first_name || ' ' || e.last_name`, 'ilike', like as string),
          ]),
        ),
      )
      .orderBy('t.created_at', 'desc')
      .orderBy('t.id', 'desc')
      .limit(ALL_PAGE_SIZE)
      .offset((filters.page - 1) * ALL_PAGE_SIZE)
      .execute();

    return {
      total: Number(rows[0]?.total ?? (filters.page > 1 ? await this.count(filters) : 0)),
      requests: rows.map((row) => ({
        number: row.number,
        title: row.title,
        /* The column's check holds it to the seven (TDD 4.2). */
        status: row.status as Status,
        priority: row.priority_confirmed ? row.confirmed_label : row.suggested_label,
        requester: `${row.first_name} ${row.last_name}`,
        department: row.requester_department,
        requestType: row.request_type,
        agent:
          row.agent_first_name === null
            ? null
            : `${row.agent_first_name} ${row.agent_last_name ?? ''}`,
        createdAt: row.created_at,
        waitingTooLong: row.waiting_too_long,
        onHoldReason: row.status === 'ON_HOLD' ? row.on_hold_reason : null,
        reopened: row.reopen_count,
      })),
    };
  }

  /** How many match, for a page past the last, which has no row to say so. */
  private async count(filters: AllFilters): Promise<number> {
    const { total } = await this.page({ ...filters, page: 1 });

    return total;
  }

  /** What each filter can be set to: names as they are kept today. */
  async choices(): Promise<AllChoices> {
    const [agents, departments, types, priorities] = await Promise.all([
      this.db
        .selectFrom('employee as e')
        .select(['e.id', 'e.first_name', 'e.last_name'])
        .where((eb) =>
          eb.or([
            eb.exists(
              eb
                .selectFrom('support_role as r')
                .select('r.id')
                .whereRef('r.employee_id', '=', 'e.id')
                .where('r.role', '=', 'AGENT')
                .where('r.ended_at', 'is', null),
            ),
            eb.exists(
              eb
                .selectFrom('support_ticket as t')
                .select('t.id')
                .whereRef('t.assigned_agent_id', '=', 'e.id'),
            ),
          ]),
        )
        .orderBy('e.first_name')
        .orderBy('e.last_name')
        .execute(),
      this.db
        .selectFrom('support_ticket')
        .select('requester_department')
        .distinct()
        .where('requester_department', 'is not', null)
        .orderBy('requester_department')
        .execute(),
      this.db
        .selectFrom('support_request_type')
        .select(['id', 'name'])
        .orderBy('sort')
        .orderBy('name')
        .execute(),
      this.db.selectFrom('support_priority').select(['code', 'label']).orderBy('rank').execute(),
    ]);

    return {
      agents: agents.map((one) => ({
        employeeId: one.id,
        name: `${one.first_name} ${one.last_name}`,
      })),
      departments: departments.map((one) => one.requester_department as string),
      types: types.map((one) => ({ id: one.id, name: one.name })),
      priorities,
    };
  }
}
