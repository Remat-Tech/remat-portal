import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { recordingDenials } from '../support/recording-denials.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';

/**
 * Routing a request to an agent, over HTTP against a real database. #326, Support SRS SUP 11 to
 * SUP 13, SUP 16, SUP 22, TDD 5, 7 and 15.
 */

const testDatabaseUrl = await databaseForThisFile();
const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
let typeId: string;

interface Choices {
  agents: { employeeId: string; name: string; open: number; available: boolean }[];
  priorities: { code: string }[];
  mayNote: boolean;
}

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();
  app = await startSupportApp(db, denials);
});

beforeEach(async () => {
  people = (await seed(admin)) as Record<string, string>;
  await admin.query('TRUNCATE support_request_type RESTART IDENTITY CASCADE');
  typeId = (
    await admin.query(
      `INSERT INTO support_request_type (name, sort) VALUES ('Software', 1) RETURNING id`,
    )
  ).rows[0].id;
  await admin.query('UPDATE support_settings SET employee_may_suggest_priority = true');
  await admin.query('TRUNCATE support_ticket_counter');
  /* Two admins, and two agents of whom the officer is one. */
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'AGENT', $3), ($2, 'AGENT', $3), ($3, 'ADMIN', $3), ($4, 'ADMIN', $3)`,
    [people.teamLead, people.officer, people.ceo, people.headOfHr],
  );
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

/** Raises a request as an employee does. */
async function raise(as: string, priority: string | null = 'MEDIUM'): Promise<string> {
  const response = await app.send(
    'POST',
    '/api/support/requests',
    { employeeId: as },
    { requestTypeId: typeId, title: 'Outlook', description: 'It asks for my password.', priority },
  );
  expect(response.status).toBe(201);

  return ((await response.json()) as { number: string }).number;
}

const choicesFor = (number: string, as = people.ceo) =>
  app.send('GET', `/api/support/requests/${number}/route`, { employeeId: as });

async function choices(number: string, as = people.ceo): Promise<Choices> {
  const response = await choicesFor(number, as);
  expect(response.status).toBe(200);

  return (await response.json()) as Choices;
}

const route = (number: string, body: object, as = people.ceo) =>
  app.send(
    'POST',
    `/api/support/requests/${number}/route`,
    { employeeId: as },
    { agentId: people.teamLead, priority: 'HIGH', version: 0, ...body },
  );

async function refused(response: globalThis.Response, status: number) {
  expect(response.status).toBe(status);

  return (await response.json()) as { error: string; message: string; field?: string };
}

async function ticket(number: string) {
  const { rows } = await admin.query('SELECT * FROM support_ticket WHERE number = $1', [number]);

  return rows[0] as Record<string, unknown>;
}

async function rowsOf(table: string, number: string) {
  const { rows } = await admin.query(
    `SELECT x.* FROM ${table} x JOIN support_ticket t ON t.id = x.ticket_id
      WHERE t.number = $1 ORDER BY x.id`,
    [number],
  );

  return rows as Record<string, unknown>[];
}

const away = (agentId: string, available = false) =>
  admin.query(
    `INSERT INTO support_availability (agent_id, available, set_by) VALUES ($1, $2, $1)`,
    [agentId, available],
  );

const nameOf = async (id: string) =>
  (
    await admin.query(`SELECT first_name || ' ' || last_name AS name FROM employee WHERE id = $1`, [
      id,
    ])
  ).rows[0].name as string;

async function incoming(as = people.ceo) {
  const response = await app.send('GET', '/api/support/queue/incoming', { employeeId: as });

  return ((await response.json()) as { requests: Record<string, unknown>[] }).requests;
}

describe('who a request may be routed to', () => {
  it('is every agent, the least busy first, with their open requests (SUP 12)', async () => {
    for (let n = 0; n < 2; n += 1) {
      expect((await route(await raise(people.hrOfficer), {})).status).toBe(200);
    }
    /* Resolved is no longer work of theirs. */
    const done = await raise(people.hrOfficer);
    await route(done, { agentId: people.officer });
    await admin.query(`UPDATE support_ticket SET status = 'IN_PROGRESS' WHERE number = $1`, [done]);
    await admin.query(
      `UPDATE support_ticket SET status = 'RESOLVED', resolution = 'Fixed', resolved_by = $2,
              resolved_as = 'AGENT', resolved_at = now() WHERE number = $1`,
      [done, people.officer],
    );

    const { agents, priorities, mayNote } = await choices(await raise(people.hrOfficer));

    expect(agents).toEqual([
      {
        employeeId: people.officer,
        name: await nameOf(people.officer),
        open: 0,
        available: true,
      },
      {
        employeeId: people.teamLead,
        name: await nameOf(people.teamLead),
        open: 2,
        available: true,
      },
    ]);
    expect(priorities.map((one) => one.code)).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
    expect(mayNote).toBe(true);
  });

  it('shows one marked away last, by their latest word on it', async () => {
    const number = await raise(people.hrOfficer);
    await away(people.officer);

    const standing = async () =>
      (await choices(number)).agents.map((one) => [one.employeeId, one.available]);
    expect(await standing()).toEqual([
      [people.teamLead, true],
      [people.officer, false],
    ]);

    await away(people.officer, true);
    expect((await standing()).every(([, available]) => available)).toBe(true);
  });

  it('is never the requester (SUP 16)', async () => {
    const { agents } = await choices(await raise(people.officer));

    expect(agents.map((one) => one.employeeId)).toEqual([people.teamLead]);
  });

  it('is nobody whose role has ended, nor who has left', async () => {
    const number = await raise(people.hrOfficer);
    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_reason = 'REVOKED' WHERE employee_id = $1`,
      [people.officer],
    );
    await admin.query(
      `UPDATE employee SET start_date = '2020-01-01', exit_date = '2020-12-31',
              employment_status = 'TERMINATED' WHERE id = $1`,
      [people.teamLead],
    );

    expect((await choices(number)).agents).toEqual([]);
    expect(await refused(await route(number, {}), 409)).toMatchObject({ field: 'agentId' });
    expect(await refused(await route(number, { agentId: people.officer }), 409)).toMatchObject({
      error: 'SupportAgentCannotTake',
      field: 'agentId',
    });
  });
});

describe('routing a request', () => {
  it('assigns it at the priority confirmed, and it leaves the queue (SUP 11, SUP 13)', async () => {
    const number = await raise(people.hrOfficer);
    const [waiting] = await incoming();
    expect(waiting).toMatchObject({ number, priorityCode: 'MEDIUM', version: 0 });

    const response = await route(number, { version: waiting.version });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ number, agent: await nameOf(people.teamLead) });
    expect(await ticket(number)).toMatchObject({
      status: 'ASSIGNED',
      assigned_agent_id: people.teamLead,
      priority: 'HIGH',
      priority_confirmed: true,
      /* What the requester chose is kept (SUP 14). */
      priority_suggested: 'MEDIUM',
    });
    expect(await incoming()).toEqual([]);

    /* Its agent has it now, and nobody else who is only an agent. */
    const open = (as: string) =>
      app.send('GET', `/api/support/requests/${number}`, { employeeId: as });
    expect((await open(people.teamLead)).status).toBe(200);
    expect((await open(people.officer)).status).toBe(404);
  });

  it('writes who moved it and who routed it to whom (SUP 21)', async () => {
    const number = await raise(people.hrOfficer);
    await route(number, { note: '  They are on the second floor.  ' });

    expect((await rowsOf('support_status_change', number)).at(-1)).toMatchObject({
      from_status: 'NEW',
      to_status: 'ASSIGNED',
      changed_by: people.ceo,
      changed_as: 'ADMIN',
    });
    expect(await rowsOf('support_routing_event', number)).toMatchObject([
      {
        kind: 'ROUTED',
        from_agent_id: null,
        to_agent_id: people.teamLead,
        priority_set: 'HIGH',
        reason: 'They are on the second floor.',
        by_id: people.ceo,
      },
    ]);
  });

  it('puts a note in the chat for the agent, and never for the requester', async () => {
    const number = await raise(people.hrOfficer);
    await route(number, { note: 'They are on the second floor.' });

    const chat = async (as: string) => {
      const response = await app.send('GET', `/api/support/requests/${number}`, {
        employeeId: as,
      });
      return ((await response.json()) as { messages: { body: string; internal: boolean }[] })
        .messages;
    };
    expect(await chat(people.teamLead)).toMatchObject([
      { body: 'They are on the second floor.', internal: true, isNew: true },
    ]);
    expect(await chat(people.hrOfficer)).toEqual([]);
  });

  it('adds nothing to the chat without one', async () => {
    const number = await raise(people.hrOfficer);
    await route(number, { note: '   ' });

    expect(await rowsOf('support_message', number)).toEqual([]);
    expect((await rowsOf('support_routing_event', number))[0].reason).toBeNull();
  });

  it('is with an agent again once routed, where one had handed it back', async () => {
    const number = await raise(people.hrOfficer);
    await route(number, {});
    await admin.query(
      `UPDATE support_ticket SET status = 'NEW', assigned_agent_id = NULL, returned = true
        WHERE number = $1`,
      [number],
    );
    const [back] = await incoming();
    /* Confirmed the first time, so that is the one to start from. */
    expect(back).toMatchObject({ priorityCode: 'HIGH', version: 2 });

    expect((await route(number, { agentId: people.officer, version: 2 })).status).toBe(200);
    expect(await ticket(number)).toMatchObject({
      assigned_agent_id: people.officer,
      returned: false,
    });
  });

  it('needs an agent, a priority and the version they saw, each named', async () => {
    const number = await raise(people.hrOfficer, null);
    expect((await incoming())[0].priorityCode).toBeNull();

    for (const [body, field] of [
      [{ agentId: '' }, 'agentId'],
      [{ priority: null }, 'priority'],
      [{ priority: '' }, 'priority'],
      [{ priority: 'SOON' }, 'priority'],
      [{ note: 7 }, 'note'],
      [{ note: 'x'.repeat(5001) }, 'note'],
      [{ version: undefined }, 'version'],
    ] as const) {
      expect(await refused(await route(number, body), 400)).toMatchObject({ field });
    }
    expect(await ticket(number)).toMatchObject({ status: 'NEW', version: 0 });
  });

  it('is refused to one who is away, or who raised it, or who is no agent', async () => {
    const number = await raise(people.officer);
    await away(people.teamLead);

    expect(await refused(await route(number, {}), 409)).toEqual({
      error: 'SupportAgentCannotTake',
      message: `${await nameOf(people.teamLead)} is away. Choose another agent.`,
      field: 'agentId',
    });
    expect(await refused(await route(number, { agentId: people.officer }), 409)).toMatchObject({
      error: 'SupportAgentCannotTake',
    });
    expect(await refused(await route(number, { agentId: people.hrOfficer }), 409)).toMatchObject({
      error: 'SupportAgentCannotTake',
    });
    expect(await ticket(number)).toMatchObject({ status: 'NEW', version: 0 });
    expect(await rowsOf('support_routing_event', number)).toEqual([]);
  });

  it('is an admin’s for a request of their own too, but with no note', async () => {
    const number = await raise(people.ceo);

    expect((await choices(number)).mayNote).toBe(false);
    expect(await refused(await route(number, { note: 'Mine' }), 400)).toMatchObject({
      field: 'note',
    });
    expect((await route(number, {})).status).toBe(200);
  });
});

describe('two admins at once (SUP 22, TDD 15)', () => {
  it('route it once: the second is told who has it, and changes nothing', async () => {
    const number = await raise(people.hrOfficer);

    const both = await Promise.all([
      route(number, { agentId: people.teamLead, note: 'One' }),
      route(number, { agentId: people.officer, note: 'Two' }, people.headOfHr),
    ]);

    expect(both.map((one) => one.status).sort()).toEqual([200, 409]);
    const first = both[0].status === 200;
    const second = await refused(both[first ? 1 : 0], 409);
    const winner = await nameOf(first ? people.ceo : people.headOfHr);
    const agent = first ? people.teamLead : people.officer;
    expect(second).toEqual({
      error: 'SupportRequestChanged',
      message: `${winner} has already routed this request to ${await nameOf(agent)}, so nothing was changed.`,
    });

    expect((await ticket(number)).assigned_agent_id).toBe(agent);
    expect(await rowsOf('support_routing_event', number)).toHaveLength(1);
    expect(await rowsOf('support_message', number)).toHaveLength(1);
  });

  it('says so to one who had already routed it themselves', async () => {
    const number = await raise(people.hrOfficer);
    await route(number, {});

    expect((await refused(await route(number, {}), 409)).message).toBe(
      `You have already routed this request to ${await nameOf(people.teamLead)}, so nothing was changed.`,
    );
  });

  it('is refused where it changed but still waits, and goes through once seen again', async () => {
    const number = await raise(people.hrOfficer);
    await admin.query(`UPDATE support_ticket SET priority = 'LOW' WHERE number = $1`, [number]);

    expect((await refused(await route(number, {}), 409)).error).toBe('SupportRequestChanged');
    expect((await route(number, { version: 1 })).status).toBe(200);
  });
});

describe('who may route', () => {
  it('is admins only, and nobody else learns whether there is such a request', async () => {
    const number = await raise(people.hrOfficer);

    for (const as of [people.hrOfficer, people.teamLead, people.officer]) {
      const body = await refused(await route(number, {}, as), 404);
      expect(await refused(await choicesFor(number, as), 404)).toEqual(body);
      expect(await refused(await route('SUP-2026-999999', {}, as), 404)).toEqual(body);
    }
    expect((await choicesFor('SUP-2026-999999')).status).toBe(404);
    expect(denials.entries.length).toBeGreaterThan(0);
    expect(await ticket(number)).toMatchObject({ status: 'NEW' });
  });
});
