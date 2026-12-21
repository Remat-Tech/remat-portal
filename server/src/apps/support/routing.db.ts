/** Database access for routing. #326, Support TDD 5 and 7. */

import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from '../../core/db/index.js';
import {
  type AgentToChoose,
  type RoutedRequest,
  type Routing,
  SupportAgentCannotTake,
  SupportRequestChanged,
} from './routing.js';
import { type LockedRequest, lockRequest, moveRequest } from './status.db.js';

export class SupportRoutingRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Everybody holding the agent role but the requester (SUP 16), with their open requests and
   * whether they are in, in one query (SUP 12, TDD 7). Those available first, then the fewest open
   * requests, so the least busy is at the top.
   */
  async agents(requesterId: string): Promise<AgentToChoose[]> {
    const rows = await this.agentsAsTheyStand(this.db)
      .where('e.id', '<>', requesterId)
      .orderBy('available', 'desc')
      .orderBy('open')
      .orderBy('e.last_name')
      .orderBy('e.first_name')
      .orderBy('e.id')
      .execute();

    return rows.map((row) => ({
      employeeId: row.id,
      name: `${row.first_name} ${row.last_name}`,
      open: Number(row.open),
      available: row.available,
    }));
  }

  /**
   * Routes a New request (SUP 11 to SUP 13): Assigned to the agent at the priority confirmed, with
   * its history, its routing event and any note, all of it or none.
   *
   * The request is locked first, so of two admins routing it at once the second finds the version
   * moved on, and is told by whom and to whom rather than overwriting them (SUP 22). The agent is
   * asked about again here, since they may have gone away since the panel opened.
   */
  async route(number: string, routing: Routing, by: string): Promise<RoutedRequest> {
    return this.db.transaction().execute(async (on) => {
      const request = await lockRequest(on, number);

      if (request.version !== routing.version || request.status !== 'NEW') {
        throw new SupportRequestChanged(await whatHappened(on, request, by));
      }
      if (request.requesterId === routing.agentId) {
        throw new SupportAgentCannotTake(
          'They raised this request, so they cannot work on it. Choose another agent.',
        );
      }

      const agent = await this.agentsAsTheyStand(on)
        .where('e.id', '=', routing.agentId)
        .executeTakeFirst();
      if (agent === undefined) {
        throw new SupportAgentCannotTake(
          'They do not hold the agent role any more. Choose another agent.',
        );
      }
      const name = `${agent.first_name} ${agent.last_name}`;
      if (!agent.available) {
        throw new SupportAgentCannotTake(`${name} is away. Choose another agent.`);
      }

      await moveRequest(on, request, {
        to: 'ASSIGNED',
        by,
        as: 'ADMIN',
        with: {
          assigned_agent_id: routing.agentId,
          priority: routing.priority,
          priority_confirmed: true,
          /* With an agent again, where one had handed it back. */
          returned: false,
        },
      });

      await on
        .insertInto('support_routing_event')
        .values({
          ticket_id: request.id,
          kind: 'ROUTED',
          to_agent_id: routing.agentId,
          priority_set: routing.priority,
          reason: routing.note,
          by_id: by,
        })
        .execute();

      /* In the chat too, where the agent reads it (the user, 21 December 2026). */
      if (routing.note !== null) {
        await on
          .insertInto('support_message')
          .values({
            ticket_id: request.id,
            author_id: by,
            author_as: 'ADMIN',
            visibility: 'INTERNAL',
            body: routing.note,
          })
          .execute();
      }

      return { number, agent: name };
    });
  }

  /** Each live agent, with how many requests they have open and whether they are in. */
  private agentsAsTheyStand(on: Kysely<Database>) {
    return on
      .selectFrom('support_role as sr')
      .innerJoin('employee as e', 'e.id', 'sr.employee_id')
      .select((eb) => [
        'e.id',
        'e.first_name',
        'e.last_name',
        eb
          .selectFrom('support_ticket as t')
          .select((inner) => inner.fn.countAll<string>().as('n'))
          .whereRef('t.assigned_agent_id', '=', 'e.id')
          .where('t.status', 'not in', ['RESOLVED', 'CLOSED'])
          .as('open'),
        /* Their latest word on it; nobody who has never said is away (SUP 55). */
        sql<boolean>`coalesce(
          (SELECT a.available FROM support_availability a
            WHERE a.agent_id = e.id ORDER BY a.set_at DESC, a.id DESC LIMIT 1), true)`.as(
          'available',
        ),
      ])
      .where('sr.role', '=', 'AGENT')
      .where('sr.ended_at', 'is', null);
  }
}

/** Why a request cannot be routed as it was last seen, for the admin who came second. */
async function whatHappened(
  on: Transaction<Database>,
  request: LockedRequest,
  readerId: string,
): Promise<string> {
  if (request.status === 'NEW') {
    return 'This request changed while you had it open, so it was not routed. Check it, then route it again.';
  }

  const last = await on
    .selectFrom('support_routing_event as re')
    .innerJoin('employee as by', 'by.id', 're.by_id')
    .innerJoin('employee as agent', 'agent.id', 're.to_agent_id')
    .innerJoin('support_ticket as t', (join) =>
      join.onRef('t.id', '=', 're.ticket_id').onRef('t.assigned_agent_id', '=', 're.to_agent_id'),
    )
    .select([
      're.by_id',
      'by.first_name as by_first_name',
      'by.last_name as by_last_name',
      'agent.first_name as agent_first_name',
      'agent.last_name as agent_last_name',
    ])
    .where('re.ticket_id', '=', request.id)
    .orderBy('re.id', 'desc')
    .executeTakeFirst();

  if (last === undefined) {
    return 'This request is not waiting to be routed any more, so nothing was changed.';
  }

  const who =
    last.by_id === readerId ? 'You have' : `${last.by_first_name} ${last.by_last_name} has`;

  return `${who} already routed this request to ${last.agent_first_name} ${last.agent_last_name}, so nothing was changed.`;
}
