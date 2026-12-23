import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { recordingDenials } from '../support/recording-denials.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';

/**
 * All requests, an admin's: every request, searched and filtered, over HTTP against a real
 * database. #329, Support SRS 13.2, TDD 7 and 11.
 */

const testDatabaseUrl = await databaseForThisFile();
const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
let software: string;
let network: string;

interface Listed {
  number: string;
  title: string;
  status: string;
  priority: string | null;
  requester: string;
  department: string | null;
  requestType: string;
  agent: string | null;
  createdAt: string;
  waitingTooLong: boolean;
  onHoldReason: string | null;
  reopened: number;
}

interface All {
  requests: Listed[];
  total: number;
  page: number;
  pageSize: number;
  choices: {
    agents: { employeeId: string; name: string }[];
    departments: string[];
    types: { id: string; name: string }[];
    priorities: { code: string; label: string }[];
  };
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
  const { rows } = await admin.query(
    `INSERT INTO support_request_type (name, sort) VALUES ('Software', 1), ('Network', 2)
     RETURNING id`,
  );
  [software, network] = rows.map((one: { id: string }) => one.id);
  await admin.query('UPDATE support_settings SET employee_may_suggest_priority = true');
  await admin.query('TRUNCATE support_ticket_counter');
  /* An admin, and two agents. */
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'ADMIN', $1), ($2, 'AGENT', $1), ($3, 'AGENT', $1)`,
    [people.ceo, people.teamLead, people.officer],
  );
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

/** Raises a request as an employee does, raised the given minutes ago. */
async function raise(
  title: string,
  {
    as = people.hrOfficer,
    type = software,
    priority = 'MEDIUM' as string | null,
    minutesAgo = 0,
    description = 'It asks for my password.',
  } = {},
): Promise<string> {
  const response = await app.send(
    'POST',
    '/api/support/requests',
    { employeeId: as },
    { requestTypeId: type, title, description, priority },
  );
  expect(response.status).toBe(201);
  const { number } = (await response.json()) as { number: string };
  await admin.query(
    `UPDATE support_ticket SET created_at = now() - make_interval(mins => $1) WHERE number = $2`,
    [minutesAgo, number],
  );

  return number;
}

async function routeTo(number: string, agentId = people.teamLead, priority = 'HIGH') {
  const { version } = (
    await admin.query('SELECT version FROM support_ticket WHERE number = $1', [number])
  ).rows[0] as { version: number };
  const response = await app.send(
    'POST',
    `/api/support/requests/${number}/route`,
    { employeeId: people.ceo },
    { agentId, priority, version },
  );
  expect(response.status).toBe(200);
}

const ask = (query = '', as = people.ceo) =>
  app.send('GET', `/api/support/requests${query === '' ? '' : `?${query}`}`, { employeeId: as });

async function all(query = ''): Promise<All> {
  const response = await ask(query);
  expect(response.status).toBe(200);

  return (await response.json()) as All;
}

const numbers = ({ requests }: All) => requests.map((one) => one.number);

const nameOf = async (id: string) =>
  (
    await admin.query(`SELECT first_name || ' ' || last_name AS name FROM employee WHERE id = $1`, [
      id,
    ])
  ).rows[0].name as string;

describe('all requests', () => {
  it('is every request in every status, newest first, Closed included', async () => {
    const oldest = await raise('Oldest', { minutesAgo: 300 });
    const closed = await raise('Closed', { minutesAgo: 200 });
    const assigned = await raise('Assigned', { minutesAgo: 100 });
    const fresh = await raise('Fresh');
    await routeTo(assigned);
    /* Closed the way it gets there. */
    await routeTo(closed);
    for (const step of [
      `status = 'IN_PROGRESS'`,
      `status = 'RESOLVED', resolution = 'Done', resolved_by = $2, resolved_as = 'AGENT',
       resolved_at = now()`,
      `status = 'CLOSED', closed_at = now(), closed_by_kind = 'EMPLOYEE'`,
    ]) {
      await admin.query(
        `UPDATE support_ticket SET ${step} WHERE number = $1 AND $2::bigint IS NOT NULL`,
        [closed, people.teamLead],
      );
    }

    const found = await all();

    expect(numbers(found)).toEqual([fresh, assigned, closed, oldest]);
    expect(found).toMatchObject({ total: 4, page: 1, pageSize: 20 });
    expect(found.requests[1]).toEqual({
      number: assigned,
      title: 'Assigned',
      status: 'ASSIGNED',
      priority: 'High',
      requester: await nameOf(people.hrOfficer),
      department: expect.any(String) as string,
      requestType: 'Software',
      agent: await nameOf(people.teamLead),
      createdAt: expect.any(String) as string,
      waitingTooLong: false,
      onHoldReason: null,
      reopened: 0,
    });
    expect(found.requests[0]).toMatchObject({ status: 'NEW', agent: null, priority: 'Medium' });
  });

  it('comes twenty to a page, with how many there are in all', async () => {
    for (let i = 0; i < 23; i += 1) {
      await raise(`Request ${String(i)}`, { minutesAgo: 100 - i });
    }

    const first = await all();
    const second = await all('page=2');
    const past = await all('page=3');

    expect(first.requests).toHaveLength(20);
    expect(first.requests[0].title).toBe('Request 22');
    expect(second.requests.map((one) => one.title)).toEqual([
      'Request 2',
      'Request 1',
      'Request 0',
    ]);
    expect(second).toMatchObject({ total: 23, page: 2 });
    expect(past).toMatchObject({ requests: [], total: 23, page: 3 });
  });

  it('marks one New for longer than the reminder time, on hold with its reason, and reopened', async () => {
    await admin.query('UPDATE support_settings SET unrouted_reminder_minutes = 60');
    const waiting = await raise('Waiting long', { minutesAgo: 61 });
    const recent = await raise('Recent', { minutesAgo: 59 });
    const handedBack = await raise('Handed back', { minutesAgo: 600 });
    const held = await raise('Held');
    const reopened = await raise('Reopened');
    /* Handed back ten minutes ago, as #330 will: it has waited since then. */
    await admin.query(`UPDATE support_ticket SET returned = true WHERE number = $1`, [handedBack]);
    await admin.query(
      `INSERT INTO support_routing_event (ticket_id, kind, from_agent_id, reason, by_id, at)
       SELECT id, 'RETURNED', $2, 'Not mine', $2, now() - interval '10 minutes'
         FROM support_ticket WHERE number = $1`,
      [handedBack, people.teamLead],
    );
    await routeTo(held);
    await admin.query(`UPDATE support_ticket SET status = 'IN_PROGRESS' WHERE number = $1`, [held]);
    await admin.query(
      `UPDATE support_ticket SET status = 'ON_HOLD', on_hold_reason = 'Waiting on the vendor'
        WHERE number = $1`,
      [held],
    );
    await admin.query(`UPDATE support_ticket SET reopen_count = 2 WHERE number = $1`, [reopened]);

    const marks = Object.fromEntries(
      (await all()).requests.map((one) => [
        one.number,
        [one.waitingTooLong, one.onHoldReason, one.reopened],
      ]),
    );

    expect(marks[waiting]).toEqual([true, null, 0]);
    expect(marks[recent]).toEqual([false, null, 0]);
    expect(marks[handedBack]).toEqual([false, null, 0]);
    expect(marks[held]).toEqual([false, 'Waiting on the vendor', 0]);
    expect(marks[reopened]).toEqual([false, null, 2]);
  });
});

describe('finding a request', () => {
  it('finds one by its number, whole or in part, and by keyword or requester', async () => {
    const outlook = await raise('Outlook asks for my password');
    const vpn = await raise('VPN drops', {
      as: people.engineer,
      description: 'Every five minutes, at home.',
    });

    expect(numbers(await all(`q=${outlook}`))).toEqual([outlook]);
    expect(numbers(await all(`q=${vpn.slice(-3)}`))).toEqual([vpn]);
    expect(numbers(await all('q=outlook'))).toEqual([outlook]);
    expect(numbers(await all('q=five%20MINUTES'))).toEqual([vpn]);
    const engineer = (await nameOf(people.engineer)).split(' ');
    expect(numbers(await all(`q=${encodeURIComponent(engineer.join(' '))}`))).toEqual([vpn]);
    expect(numbers(await all('q=100%25'))).toEqual([]);
    expect(numbers(await all('q=%20%20'))).toEqual([vpn, outlook]);
  });

  it('never searches the messages', async () => {
    const number = await raise('Printer');
    await routeTo(number);
    await app.send(
      'POST',
      `/api/support/requests/${number}/messages`,
      { employeeId: people.teamLead },
      { body: 'Secret word: platypus', visibility: 'INTERNAL' },
    );

    expect(numbers(await all('q=platypus'))).toEqual([]);
  });

  it('filters by agent, exactly that agent’s, or nobody’s', async () => {
    const lead = await raise('Lead’s');
    const officer = await raise('Officer’s');
    const nobody = await raise('Nobody’s');
    await routeTo(lead, people.teamLead);
    await routeTo(officer, people.officer);

    expect(numbers(await all(`agent=${people.teamLead}`))).toEqual([lead]);
    expect(numbers(await all(`agent=${people.officer}`))).toEqual([officer]);
    expect(numbers(await all('agent=none'))).toEqual([nobody]);
  });

  it('filters by status, department, type, priority and the day raised, together', async () => {
    const a = await raise('A', { type: network, priority: 'LOW', minutesAgo: 3 * 24 * 60 });
    const b = await raise('B', { type: network, priority: 'HIGH' });
    const c = await raise('C', { as: people.engineer, priority: null });
    await routeTo(b, people.teamLead, 'CRITICAL');
    const department = (
      await admin.query('SELECT requester_department FROM support_ticket WHERE number = $1', [c])
    ).rows[0].requester_department as string;
    const today = new Date().toISOString().slice(0, 10);
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600_000).toISOString().slice(0, 10);

    expect(numbers(await all('status=NEW'))).toEqual([c, a]);
    expect(numbers(await all(`type=${network}`))).toEqual([b, a]);
    expect(numbers(await all('priority=CRITICAL'))).toEqual([b]);
    expect(numbers(await all('priority=LOW'))).toEqual([a]);
    expect(numbers(await all(`department=${encodeURIComponent(department)}`))).toContain(c);
    expect(numbers(await all(`from=${today}`))).toEqual([c, b]);
    expect(numbers(await all(`to=${threeDaysAgo}`))).toEqual([a]);
    expect(numbers(await all(`from=${threeDaysAgo}&to=${threeDaysAgo}&type=${network}`))).toEqual([
      a,
    ]);
    expect(numbers(await all(`status=NEW&type=${network}`))).toEqual([a]);
  });

  it('offers each filter what it can be set to', async () => {
    await raise('One', { as: people.engineer });
    const routed = await raise('Two');
    await routeTo(routed, people.officer);
    /* An agent no longer, who still has a request. */
    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $2, ended_reason = 'REVOKED'
        WHERE employee_id = $1 AND role = 'AGENT'`,
      [people.officer, people.ceo],
    );

    const { choices } = await all();

    expect(choices.agents.map((one) => one.employeeId).sort()).toEqual(
      [people.teamLead, people.officer].sort(),
    );
    expect(choices.departments.length).toBeGreaterThan(0);
    expect(choices.types.map((one) => one.name)).toEqual(['Software', 'Network']);
    expect(choices.priorities.map((one) => one.code)).toEqual([
      'CRITICAL',
      'HIGH',
      'MEDIUM',
      'LOW',
    ]);
  });

  it('refuses a filter it cannot read, naming it', async () => {
    for (const [query, field] of [
      ['status=OPEN', 'status'],
      ['agent=kofi', 'agent'],
      ['type=x', 'type'],
      ['from=2026-02-30', 'from'],
      ['to=yesterday', 'to'],
      ['from=2026-12-02&to=2026-12-01', 'to'],
      [`q=${'x'.repeat(201)}`, 'q'],
      ['page=0', 'page'],
      ['status=NEW&status=CLOSED', 'status'],
    ] as const) {
      const response = await ask(query);
      expect(response.status, query).toBe(400);
      expect(await response.json()).toMatchObject({ field });
    }
  });
});

describe('who may see all requests', () => {
  it('is admins only, refused without a word to anybody else', async () => {
    await raise('Mine');

    for (const as of [people.hrOfficer, people.teamLead, people.officer]) {
      expect((await ask('', as)).status).toBe(404);
    }
    expect(denials.entries.length).toBeGreaterThan(0);
  });

  it('shows the admin its own requests too, and says so in /support/me', async () => {
    const own = await raise('Their own', { as: people.ceo });

    expect(numbers(await all())).toEqual([own]);
    const views = await app.send('GET', '/api/support/me', { employeeId: people.ceo });
    expect(await views.json()).toMatchObject({ allRequests: true });
  });

  it('opens any request with its agent and its priority’s code', async () => {
    const number = await raise('Routed');
    await routeTo(number, people.teamLead, 'CRITICAL');
    const unrouted = await raise('Unrouted', { priority: null });

    const page = (await (
      await app.send('GET', `/api/support/requests/${number}`, { employeeId: people.ceo })
    ).json()) as { agent: string | null; priorityCode: string | null; reading: string };
    const waiting = (await (
      await app.send('GET', `/api/support/requests/${unrouted}`, { employeeId: people.ceo })
    ).json()) as { agent: string | null; priorityCode: string | null };

    expect(page).toMatchObject({
      agent: await nameOf(people.teamLead),
      priorityCode: 'CRITICAL',
      reading: 'ADMIN',
    });
    expect(waiting).toMatchObject({ agent: null, priorityCode: null });
  });
});
