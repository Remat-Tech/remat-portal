import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';

/**
 * The support tables, against a real database. #316, Support TDD 4, 5 and 15.
 *
 * Only what the schema decides on its own: the status graph, what each status needs, who may be
 * assigned, the number, the version, and that nothing is deleted or rewritten. Everything here
 * is plain SQL on an owner connection, so that "even with SQL" is what is tested.
 */

const testDatabaseUrl = await databaseForThisFile();

let admin: Client;
let requester: string;
let agent: string;
let otherAgent: string;
let lead: string;

const TABLES = [
  'support_role',
  'support_availability',
  'support_settings',
  'support_request_type',
  'support_priority',
  'support_ticket',
  'support_ticket_counter',
  'support_status_change',
  'support_routing_event',
  'support_message',
  'support_attachment',
  'support_read',
];

beforeAll(async () => {
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();

  await seed(admin);

  const { rows } = await admin.query<{ id: string }>('SELECT id FROM employee ORDER BY id LIMIT 4');
  [requester, agent, otherAgent, lead] = rows.map((row) => row.id);
});

afterAll(async () => {
  await admin?.end();
});

/* Each test in a transaction of its own, rolled back afterwards, which is also what lets a
   refused statement be undone to a savepoint. The two agents hold the role in every test. */
beforeEach(async () => {
  await admin.query('BEGIN');
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'AGENT', $3), ($2, 'AGENT', $3), ($3, 'ADMIN', $3)`,
    [agent, otherAgent, lead],
  );

  return async () => {
    await admin.query('ROLLBACK');
  };
});

/** The constraint a statement was refused by, or the message where a trigger refused it. */
async function refusedBy(sql: string, params: unknown[] = []): Promise<string | null> {
  try {
    await admin.query('SAVEPOINT attempt');
    await admin.query(sql, params);
    await admin.query('RELEASE SAVEPOINT attempt');
    return null;
  } catch (error) {
    await admin.query('ROLLBACK TO SAVEPOINT attempt');
    const { constraint, message } = error as { constraint?: string; message: string };
    return constraint ?? message;
  }
}

/** A New request from `by`, of the Hardware type. */
async function aTicket(by = requester, createdAt?: string): Promise<string> {
  return (
    await admin.query<{ id: string }>(
      `INSERT INTO support_ticket (requester_id, request_type_id, title, description, created_at)
       SELECT $1, id, 'The printer is jammed', 'Paper everywhere.', coalesce($2::timestamptz, now())
         FROM support_request_type WHERE name = 'Hardware'
       RETURNING id`,
      [by, createdAt ?? null],
    )
  ).rows[0].id;
}

async function ticket(id: string): Promise<Record<string, unknown>> {
  return (await admin.query('SELECT * FROM support_ticket WHERE id = $1', [id])).rows[0];
}

/* ------------------------------------------------------------------ moving a request */

const STATUSES = [
  'NEW',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
] as const;
type Status = (typeof STATUSES)[number];

/**
 * Everything a request in `to` needs, so that a refused move is refused by the graph and never
 * by a constraint. An agent is kept where there is one, and given where the status needs one.
 */
function intoSql(to: Status): string {
  return `UPDATE support_ticket SET
            status = '${to}',
            assigned_agent_id = CASE
                WHEN '${to}' = 'NEW' THEN NULL
                WHEN '${to}' IN ('RESOLVED', 'CLOSED') THEN assigned_agent_id
                ELSE coalesce(assigned_agent_id, $2::bigint)
            END,
            priority_confirmed = true,
            returned = ${to === 'NEW' ? 'true' : 'returned'},
            on_hold_reason = ${to === 'ON_HOLD' ? "'Waiting on the vendor'" : 'on_hold_reason'},
            resolution = coalesce(resolution, 'Cleared the jam'),
            resolved_by = coalesce(resolved_by, $3::bigint),
            resolved_as = coalesce(resolved_as, 'ADMIN'),
            resolved_at = coalesce(resolved_at, now()),
            closed_at = ${to === 'CLOSED' ? 'now()' : 'NULL'},
            closed_by_kind = ${to === 'CLOSED' ? "'ADMIN'" : 'NULL'}
          WHERE id = $1`;
}

async function move(id: string, to: Status): Promise<string | null> {
  return refusedBy(intoSql(to), [id, agent, lead]);
}

/** Where each starting point is, and the allowed moves that get a request there. */
const STARTS = {
  NEW: [],
  ASSIGNED: ['ASSIGNED'],
  IN_PROGRESS: ['ASSIGNED', 'IN_PROGRESS'],
  WAITING_ON_EMPLOYEE: ['ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_EMPLOYEE'],
  ON_HOLD: ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD'],
  'RESOLVED by its agent': ['ASSIGNED', 'IN_PROGRESS', 'RESOLVED'],
  'RESOLVED from New, with no agent': ['RESOLVED'],
  'CLOSED with its agent': ['ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'],
  'CLOSED with no agent': ['RESOLVED', 'CLOSED'],
} as const satisfies Record<string, readonly Status[]>;

type Start = keyof typeof STARTS;

/**
 * SRS section 5, written out here rather than read from the migration, so that the two are
 * checked against each other. A request with no agent reopens to New (TDD 5), a Closed one too
 * (#316); one with an agent reopens to them, In Progress.
 */
const ALLOWED: Record<Start, readonly Status[]> = {
  NEW: ['ASSIGNED', 'RESOLVED'],
  ASSIGNED: ['IN_PROGRESS', 'NEW'],
  IN_PROGRESS: ['WAITING_ON_EMPLOYEE', 'ON_HOLD', 'RESOLVED', 'NEW'],
  WAITING_ON_EMPLOYEE: ['IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'NEW'],
  ON_HOLD: ['IN_PROGRESS', 'RESOLVED', 'NEW'],
  'RESOLVED by its agent': ['CLOSED', 'IN_PROGRESS'],
  'RESOLVED from New, with no agent': ['CLOSED', 'NEW'],
  'CLOSED with its agent': ['IN_PROGRESS'],
  'CLOSED with no agent': ['NEW'],
};

const MOVES = (Object.keys(STARTS) as Start[]).flatMap((start) =>
  STATUSES.filter((to) => to !== start.split(' ')[0]).map((to) => ({
    start,
    to,
    allowed: ALLOWED[start].includes(to),
  })),
);

describe('a move', () => {
  it.each(MOVES)('from $start to $to is allowed: $allowed', async ({ start, to, allowed }) => {
    const id = await aTicket();
    for (const step of STARTS[start]) {
      expect(await move(id, step)).toBeNull();
    }

    const refused = await move(id, to);

    if (allowed) {
      expect(refused).toBeNull();
      expect((await ticket(id)).status).toBe(to);
    } else {
      expect(refused).toMatch(/cannot move from/);
    }
  });

  it('is every pair there is, so that a status left out of the table is not passing by accident', () => {
    expect(MOVES).toHaveLength(9 * 6);
    expect(MOVES.filter((one) => one.allowed)).toHaveLength(21);
  });

  it('leaves the status alone when only something else changes', async () => {
    const id = await aTicket();

    expect(
      await refusedBy(`UPDATE support_ticket SET priority = 'HIGH' WHERE id = $1`, [id]),
    ).toBeNull();
  });

  it('back to New from an agent marks it Returned (SUP 23)', async () => {
    const id = await aTicket();
    await move(id, 'ASSIGNED');

    expect(
      await refusedBy(
        `UPDATE support_ticket SET status = 'NEW', assigned_agent_id = NULL WHERE id = $1`,
        [id],
      ),
    ).toMatch(/marked Returned/);
    expect(await move(id, 'NEW')).toBeNull();
    expect((await ticket(id)).returned).toBe(true);
  });
});

describe('a request raised', () => {
  it('is New, unassigned, Low and unconfirmed', async () => {
    expect(await ticket(await aTicket())).toMatchObject({
      status: 'NEW',
      assigned_agent_id: null,
      priority: 'LOW',
      priority_suggested: null,
      priority_confirmed: false,
      returned: false,
      reopen_count: 0,
      version: 0,
    });
  });

  it('is never raised in any other status', async () => {
    expect(
      await refusedBy(
        `INSERT INTO support_ticket (requester_id, request_type_id, title, description, status)
         SELECT $1, id, 'Raised late', 'Already moving.', 'IN_PROGRESS'
           FROM support_request_type LIMIT 1`,
        [requester],
      ),
    ).toMatch(/raised as New/);
  });
});

/* ------------------------------------------------------------------------- the number */

describe('the number', () => {
  it('is SUP, the year and six digits, counting up from one (SUP 06)', async () => {
    const first = await ticket(await aTicket(requester, '2026-03-01T10:00:00Z'));
    const second = await ticket(await aTicket(requester, '2026-03-01T11:00:00Z'));

    expect(first.number).toBe('SUP-2026-000001');
    expect(second.number).toBe('SUP-2026-000002');
  });

  it('starts again at one each year', async () => {
    await aTicket(requester, '2026-12-31T23:59:00Z');

    expect((await ticket(await aTicket(requester, '2027-01-01T00:01:00Z'))).number).toBe(
      'SUP-2027-000001',
    );
  });

  it('is the database’s, whatever an insert says', async () => {
    const { rows } = await admin.query<{ number: string }>(
      `INSERT INTO support_ticket (number, requester_id, request_type_id, title, description)
       SELECT 'SUP-1999-999999', $1, id, 'Mine', 'Numbered by hand.' FROM support_request_type LIMIT 1
       RETURNING number`,
      [requester],
    );

    expect(rows[0].number).toMatch(/^SUP-\d{4}-000001$/);
  });

  it('is given to a request the application raises, which cannot touch the counter', async () => {
    await admin.query('SET LOCAL ROLE lms_app');
    const { rows } = await admin.query<{ number: string }>(
      `INSERT INTO support_ticket (requester_id, request_type_id, title, description)
       SELECT $1, id, 'From the app', 'As lms_app.' FROM support_request_type LIMIT 1
       RETURNING number`,
      [requester],
    );
    const counter = await refusedBy('SELECT * FROM support_ticket_counter');
    await admin.query('RESET ROLE');

    expect(rows[0].number).toMatch(/^SUP-\d{4}-000001$/);
    expect(counter).toMatch(/permission denied/);
  });
});

/* -------------------------------------------------------------------- what each needs */

describe('a request', () => {
  it('is never On Hold without a reason (SUP 19)', async () => {
    const id = await aTicket();
    await move(id, 'ASSIGNED');
    await move(id, 'IN_PROGRESS');

    expect(
      await refusedBy(`UPDATE support_ticket SET status = 'ON_HOLD' WHERE id = $1`, [id]),
    ).toBe('t_hold_reason');
  });

  it('is never Resolved without what was done, by whom, as what and when (SUP 20, SUP 28)', async () => {
    const id = await aTicket();

    expect(
      await refusedBy(
        `UPDATE support_ticket SET status = 'RESOLVED', resolved_by = $2, resolved_as = 'ADMIN',
                resolved_at = now() WHERE id = $1`,
        [id, lead],
      ),
    ).toBe('t_resolved_shape');
  });

  it('is Closed exactly when it has a closing time', async () => {
    const id = await aTicket();
    await move(id, 'RESOLVED');

    expect(await refusedBy(`UPDATE support_ticket SET status = 'CLOSED' WHERE id = $1`, [id])).toBe(
      't_closed_shape',
    );
    expect(await refusedBy(`UPDATE support_ticket SET closed_at = now() WHERE id = $1`, [id])).toBe(
      't_closed_shape',
    );
  });

  it('is New exactly while it is nobody’s', async () => {
    const id = await aTicket();

    expect(
      await refusedBy(
        `UPDATE support_ticket SET assigned_agent_id = $2, priority_confirmed = true WHERE id = $1`,
        [id, agent],
      ),
    ).toBe('t_new_unassigned');
  });

  it('is never assigned without a confirmed priority (SUP 13)', async () => {
    const id = await aTicket();

    expect(
      await refusedBy(
        `UPDATE support_ticket SET status = 'ASSIGNED', assigned_agent_id = $2 WHERE id = $1`,
        [id, agent],
      ),
    ).toBe('t_assigned_confirmed');
  });

  it('is never assigned to the agent who raised it (SUP 16)', async () => {
    const id = await aTicket(agent);

    expect(await move(id, 'ASSIGNED')).toBe('t_not_own');
  });

  it('is never a duplicate of itself', async () => {
    const id = await aTicket();

    expect(await refusedBy(`UPDATE support_ticket SET duplicate_of = id WHERE id = $1`, [id])).toBe(
      't_dup_not_self',
    );
  });

  it('is a duplicate of another', async () => {
    const main = await aTicket();
    const id = await aTicket();

    expect(
      await refusedBy(`UPDATE support_ticket SET duplicate_of = $2 WHERE id = $1`, [id, main]),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------- who is assigned */

describe('assigning a request', () => {
  const ASSIGN = `UPDATE support_ticket SET status = 'ASSIGNED', assigned_agent_id = $2,
                         priority_confirmed = true WHERE id = $1`;

  async function markAvailable(who: string, available: boolean): Promise<void> {
    await admin.query(
      `INSERT INTO support_availability (agent_id, available, set_by) VALUES ($1, $2, $1)`,
      [who, available],
    );
  }

  it('goes to an agent nobody has marked away (SUP 11)', async () => {
    expect(await refusedBy(ASSIGN, [await aTicket(), agent])).toBeNull();
  });

  it('is refused to somebody without the agent role', async () => {
    expect(await refusedBy(ASSIGN, [await aTicket(), lead])).toMatch(/agent role/);
  });

  it('is refused to an agent whose role has ended', async () => {
    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $2, ended_reason = 'REVOKED'
        WHERE employee_id = $1 AND role = 'AGENT'`,
      [agent, lead],
    );

    expect(await refusedBy(ASSIGN, [await aTicket(), agent])).toMatch(/agent role/);
  });

  it('is refused to an agent marked away, and goes to them once they are back (SUP 12)', async () => {
    await markAvailable(agent, false);
    expect(await refusedBy(ASSIGN, [await aTicket(), agent])).toMatch(/marked away/);

    await markAvailable(agent, true);
    expect(await refusedBy(ASSIGN, [await aTicket(), agent])).toBeNull();
  });

  it('is refused on reassignment to an agent marked away', async () => {
    const id = await aTicket();
    await refusedBy(ASSIGN, [id, agent]);
    await markAvailable(otherAgent, false);

    expect(
      await refusedBy(`UPDATE support_ticket SET assigned_agent_id = $2 WHERE id = $1`, [
        id,
        otherAgent,
      ]),
    ).toMatch(/marked away/);
  });

  it('stays with its agent when reopened while they are away, because the agent did not change', async () => {
    const id = await aTicket();
    for (const step of ['ASSIGNED', 'IN_PROGRESS', 'RESOLVED'] as const) {
      await move(id, step);
    }
    await markAvailable(agent, false);

    expect(await move(id, 'IN_PROGRESS')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- the version */

describe('the version', () => {
  it('goes up on every change, whatever changes, and updated_at with it (SUP 22)', async () => {
    const id = await aTicket();
    const before = await ticket(id);

    await move(id, 'ASSIGNED');
    await admin.query(`UPDATE support_ticket SET priority = 'HIGH' WHERE id = $1`, [id]);
    await admin.query(`UPDATE support_ticket SET version = 0 WHERE id = $1`, [id]);

    const after = await ticket(id);
    expect(after.version).toBe(3);
    expect((after.updated_at as Date).getTime()).toBeGreaterThanOrEqual(
      (before.updated_at as Date).getTime(),
    );
  });

  it('refuses a change made from a stale copy, through the WHERE the services write', async () => {
    const id = await aTicket();
    await admin.query(`UPDATE support_ticket SET priority = 'HIGH' WHERE id = $1`, [id]);

    const { rowCount } = await admin.query(
      `UPDATE support_ticket SET priority = 'LOW' WHERE id = $1 AND version = 0`,
      [id],
    );
    expect(rowCount).toBe(0);
  });
});

/* -------------------------------------------------------------- never deleted, SUP 70 */

describe('nothing is ever deleted, even with SQL', () => {
  async function aConversation(): Promise<{ id: string; message: string }> {
    const id = await aTicket();
    await admin.query(
      `INSERT INTO support_status_change (ticket_id, to_status, changed_by, changed_as)
       VALUES ($1, 'NEW', $2, 'EMPLOYEE')`,
      [id, requester],
    );
    await admin.query(
      `INSERT INTO support_routing_event (ticket_id, kind, to_agent_id, by_id)
       VALUES ($1, 'ROUTED', $2, $3)`,
      [id, agent, lead],
    );
    const message = (
      await admin.query<{ id: string }>(
        `INSERT INTO support_message (ticket_id, author_id, author_as, body)
         VALUES ($1, $2, 'EMPLOYEE', 'Still jammed') RETURNING id`,
        [id, requester],
      )
    ).rows[0].id;
    await admin.query(
      `INSERT INTO support_attachment (message_id, original_filename, storage_key, content_type,
                                       size_bytes, checksum_sha256, uploaded_by)
       VALUES ($1, 'jam.png', 'support/SUP-2026-000001/a', 'image/png', 100, repeat('a', 64), $2)`,
      [message, requester],
    );

    return { id, message };
  }

  it.each([
    'support_ticket',
    'support_status_change',
    'support_routing_event',
    'support_message',
    'support_attachment',
  ])('%s', async (table) => {
    await aConversation();

    expect(await refusedBy(`DELETE FROM ${table}`)).toMatch(/never deleted/);
  });
});

/* ------------------------------------------------------------ never rewritten, SUP 71 */

describe('the history is never rewritten', () => {
  it.each([
    [
      'support_status_change',
      `INSERT INTO support_status_change (ticket_id, to_status, changed_by,
       changed_as) VALUES ($1, 'NEW', $2, 'EMPLOYEE')`,
      `note = 'later'`,
    ],
    [
      'support_message',
      `INSERT INTO support_message (ticket_id, author_id, author_as, body)
       VALUES ($1, $2, 'EMPLOYEE', 'First')`,
      `body = 'Edited'`,
    ],
    [
      'support_attachment',
      `INSERT INTO support_attachment (ticket_id, original_filename,
       storage_key, content_type, size_bytes, checksum_sha256, uploaded_by)
       VALUES ($1, 'a.pdf', 'support/' || gen_random_uuid(), 'application/pdf', 1,
               repeat('b', 64), $2)`,
      `original_filename = 'b.pdf'`,
    ],
  ])('%s', async (table, insert, change) => {
    await admin.query(insert, [await aTicket(), requester]);

    expect(await refusedBy(`UPDATE ${table} SET ${change}`)).toMatch(/never changed/);
  });

  describe('a routing event', () => {
    async function anEscalation(): Promise<string> {
      return (
        await admin.query<{ id: string }>(
          `INSERT INTO support_routing_event (ticket_id, kind, from_agent_id, reason, by_id)
           VALUES ($1, 'ESCALATION', $2, 'Needs the network team', $2) RETURNING id`,
          [await aTicket(), agent],
        )
      ).rows[0].id;
    }

    it('is marked handled once', async () => {
      const id = await anEscalation();
      const HANDLE = `UPDATE support_routing_event SET handled_at = now() WHERE id = $1`;

      expect(await refusedBy(HANDLE, [id])).toBeNull();
      expect(await refusedBy(HANDLE, [id])).toMatch(/never changed/);
    });

    it('changes nothing else, even alongside being handled', async () => {
      const id = await anEscalation();

      expect(
        await refusedBy(
          `UPDATE support_routing_event SET handled_at = now(), reason = 'Other' WHERE id = $1`,
          [id],
        ),
      ).toMatch(/never changed/);
    });

    it('gives a reason, unless it is the routing (TDD 4.3)', async () => {
      const id = await aTicket();

      expect(
        await refusedBy(
          `INSERT INTO support_routing_event (ticket_id, kind, from_agent_id, by_id)
           VALUES ($1, 'RETURNED', $2, $2)`,
          [id, agent],
        ),
      ).toBe('re_reason');
    });
  });
});

/* ----------------------------------------------------------- messages and attachments */

describe('a message', () => {
  it('from the requester is never internal (SUP 39)', async () => {
    expect(
      await refusedBy(
        `INSERT INTO support_message (ticket_id, author_id, author_as, visibility, body)
         VALUES ($1, $2, 'EMPLOYEE', 'INTERNAL', 'Psst')`,
        [await aTicket(), requester],
      ),
    ).toBe('m_employee_public');
  });

  it('may be an internal note from an agent', async () => {
    expect(
      await refusedBy(
        `INSERT INTO support_message (ticket_id, author_id, author_as, visibility, body)
         VALUES ($1, $2, 'AGENT', 'INTERNAL', 'Toner order pending')`,
        [await aTicket(), agent],
      ),
    ).toBeNull();
  });
});

describe('an attachment', () => {
  const ATTACH = `INSERT INTO support_attachment (ticket_id, message_id, original_filename,
                    storage_key, content_type, size_bytes, checksum_sha256, uploaded_by)
                  VALUES ($1, $2, 'a.png', 'support/' || gen_random_uuid(), 'image/png', $3,
                          repeat('c', 64), $4)`;

  it('is on the request or on one message, never both nor neither', async () => {
    const id = await aTicket();
    const message = (
      await admin.query<{ id: string }>(
        `INSERT INTO support_message (ticket_id, author_id, author_as, body)
         VALUES ($1, $2, 'EMPLOYEE', 'See attached') RETURNING id`,
        [id, requester],
      )
    ).rows[0].id;

    expect(await refusedBy(ATTACH, [id, message, 1, requester])).toBe('att_owner');
    expect(await refusedBy(ATTACH, [null, null, 1, requester])).toBe('att_owner');
    expect(await refusedBy(ATTACH, [id, null, 1, requester])).toBeNull();
    expect(await refusedBy(ATTACH, [null, message, 1, requester])).toBeNull();
  });

  it('is at most 10 MB (SUP 41)', async () => {
    const id = await aTicket();

    expect(await refusedBy(ATTACH, [id, null, 10485760, requester])).toBeNull();
    expect(await refusedBy(ATTACH, [id, null, 10485761, requester])).toMatch(/size_bytes/);
  });
});

/* ---------------------------------------------------------------- roles and settings */

describe('a role', () => {
  it('is admin or agent, held once at a time, and granted again once ended', async () => {
    const GRANT = `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, $2, $3)`;

    expect(await refusedBy(GRANT, [requester, 'OWNER', lead])).toMatch(/role_check/);
    expect(await refusedBy(GRANT, [agent, 'AGENT', lead])).toBe('uq_support_role_live');

    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $2, ended_reason = 'REVOKED'
        WHERE employee_id = $1 AND role = 'AGENT'`,
      [agent, lead],
    );
    expect(await refusedBy(GRANT, [agent, 'AGENT', lead])).toBeNull();
  });
});

describe('the lists the admin keeps (#318)', () => {
  it('names every request type', async () => {
    expect(await refusedBy(`INSERT INTO support_request_type (name) VALUES ('   ')`)).toBe(
      'rt_name_given',
    );
  });

  it('keeps every priority’s meaning to 160 characters, and never empty', async () => {
    expect(
      await refusedBy(`UPDATE support_priority SET meaning = repeat('x', 161) WHERE code = 'LOW'`),
    ).toBe('p_meaning_shape');
    expect(await refusedBy(`UPDATE support_priority SET meaning = ' ' WHERE code = 'LOW'`)).toBe(
      'p_meaning_shape',
    );
    expect(
      await refusedBy(`UPDATE support_priority SET meaning = repeat('x', 160) WHERE code = 'LOW'`),
    ).toBeNull();
  });
});

describe('what the migrations put there', () => {
  it('is the four priorities, most urgent first, each with its meaning in the mockup’s words', async () => {
    const { rows } = await admin.query(
      'SELECT code, label, rank, meaning FROM support_priority ORDER BY rank',
    );

    expect(rows).toEqual([
      {
        code: 'CRITICAL',
        label: 'Critical',
        rank: 1,
        meaning:
          "I can't work at all, or many people or a client are affected, and there is no way " +
          'round it.',
      },
      {
        code: 'HIGH',
        label: 'High',
        rank: 2,
        meaning: "I can't do an important part of my job, and there is no way round it.",
      },
      {
        code: 'MEDIUM',
        label: 'Medium',
        rank: 3,
        meaning:
          'Something is not working and it slows my work down, but I can carry on, more slowly ' +
          'or another way.',
      },
      {
        code: 'LOW',
        label: 'Low',
        rank: 4,
        meaning:
          'An inconvenience, a question, a small fault, or something that would be nice to have. ' +
          'I can still work normally.',
      },
    ]);
  });

  it('is five request types, each named once ignoring case and spaces', async () => {
    const { rows } = await admin.query('SELECT name FROM support_request_type ORDER BY sort');

    expect(rows.map((row) => row.name)).toEqual([
      'Hardware',
      'Software',
      'Network / VPN',
      'Access',
      'Other',
    ]);
    expect(await refusedBy(`INSERT INTO support_request_type (name) VALUES ('  hardware ')`)).toBe(
      'uq_support_request_type_name',
    );
  });

  it('is one settings row, at its defaults, which the fixtures put back (SUP 52)', async () => {
    const { rows } = await admin.query('SELECT * FROM support_settings');

    expect(rows).toMatchObject([
      {
        id: 1,
        reopen_window_hours: 24,
        unrouted_reminder_minutes: 120,
        employee_may_suggest_priority: true,
        backup_admin_id: null,
      },
    ]);
    expect(await refusedBy('INSERT INTO support_settings (id) VALUES (2)')).toMatch(/id_check/);
  });
});

/* ---------------------------------------------------------- what lms_app may do */

describe('the application role', () => {
  it('deletes and truncates nothing in support', async () => {
    const { rows } = await admin.query(
      `SELECT t FROM unnest($1::text[]) AS t
        WHERE has_table_privilege('lms_app', t, 'DELETE')
           OR has_table_privilege('lms_app', t, 'TRUNCATE')`,
      [TABLES],
    );

    expect(rows).toEqual([]);
  });

  it('reads every table but the counter, and appends to every one but the counter and settings', async () => {
    const { rows } = await admin.query<{ t: string; s: boolean; i: boolean }>(
      `SELECT t, has_table_privilege('lms_app', t, 'SELECT') AS s,
              has_table_privilege('lms_app', t, 'INSERT') AS i
         FROM unnest($1::text[]) AS t
        WHERE NOT has_table_privilege('lms_app', t, 'SELECT')
           OR NOT has_table_privilege('lms_app', t, 'INSERT')
        ORDER BY t`,
      [TABLES],
    );

    expect(rows).toEqual([
      { t: 'support_settings', s: true, i: false },
      { t: 'support_ticket_counter', s: false, i: false },
    ]);
  });

  it('changes only the columns each table is meant to change', async () => {
    const { rows } = await admin.query(
      `SELECT t FROM unnest($1::text[]) AS t WHERE has_table_privilege('lms_app', t, 'UPDATE')`,
      [TABLES],
    );
    expect(rows).toEqual([]);

    const columns = await admin.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.column_privileges
        WHERE grantee = 'lms_app' AND privilege_type = 'UPDATE' AND table_name = ANY($1)
        ORDER BY table_name, column_name`,
      [TABLES],
    );
    const byTable = new Map<string, string[]>();
    for (const { table_name, column_name } of columns.rows) {
      byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
    }

    expect(Object.fromEntries(byTable)).toEqual({
      support_priority: ['label', 'meaning', 'retired_at'],
      support_read: ['last_message_id'],
      support_request_type: ['description', 'name', 'retired_at', 'sort'],
      support_role: ['ended_at', 'ended_by', 'ended_reason'],
      support_routing_event: ['handled_at'],
      support_settings: [
        'backup_admin_id',
        'employee_may_suggest_priority',
        'reopen_window_hours',
        'unrouted_reminder_minutes',
        'updated_by',
      ],
      /* Never its number, requester, what they wrote or suggested, its version or times. */
      support_ticket: [
        'assigned_agent_id',
        'closed_at',
        'closed_by_kind',
        'duplicate_of',
        'on_hold_reason',
        'priority',
        'priority_confirmed',
        'reopen_count',
        'request_type_id',
        'resolution',
        'resolved_as',
        'resolved_at',
        'resolved_by',
        'returned',
        'status',
      ],
    });
  });
});
