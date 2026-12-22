import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { recordingDenials } from '../support/recording-denials.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';

/**
 * Moving a request on from its workspace, and its history, over HTTP against a real database.
 * #328, Support SRS SUP 17 to SUP 22, TDD 5.
 */

const testDatabaseUrl = await databaseForThisFile();
const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
let typeId: string;

interface Page {
  status: string;
  version: number;
  messages: { body: string; visibility: string; authorAs: string }[];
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
  await admin.query('TRUNCATE support_ticket_counter');
  /* Two agents, of whom the team lead takes the requests, and an admin. */
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'AGENT', $3), ($2, 'AGENT', $3), ($3, 'ADMIN', $3)`,
    [people.teamLead, people.officer, people.ceo],
  );
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

async function versionOf(number: string): Promise<number> {
  return (await admin.query('SELECT version FROM support_ticket WHERE number = $1', [number]))
    .rows[0].version as number;
}

/** Raises a request as an employee does and, unless told not to, routes it to the team lead. */
async function raise(as = people.hrOfficer, routed = true): Promise<string> {
  const raised = await app.send(
    'POST',
    '/api/support/requests',
    { employeeId: as },
    { requestTypeId: typeId, title: 'Outlook', description: 'It asks for my password.' },
  );
  expect(raised.status).toBe(201);
  const { number } = (await raised.json()) as { number: string };

  if (routed) {
    const response = await app.send(
      'POST',
      `/api/support/requests/${number}/route`,
      { employeeId: people.ceo },
      { agentId: people.teamLead, priority: 'MEDIUM', version: await versionOf(number) },
    );
    expect(response.status).toBe(200);
  }

  return number;
}

/** Moves it as a status button does, at the version it stands at unless told otherwise. */
async function move(
  number: string,
  toStatus: string,
  {
    as = people.teamLead,
    message,
    version,
  }: { as?: string; message?: unknown; version?: number } = {},
) {
  return app.send(
    'POST',
    `/api/support/requests/${number}/status`,
    { employeeId: as },
    { toStatus, message, version: version ?? (await versionOf(number)) },
  );
}

async function moved(response: globalThis.Response): Promise<Page> {
  expect(response.status).toBe(200);

  return (await response.json()) as Page;
}

async function refused(response: globalThis.Response, status: number) {
  expect(response.status).toBe(status);

  return (await response.json()) as { error: string; message: string; field?: string };
}

const history = (number: string, as = people.teamLead) =>
  app.send('GET', `/api/support/requests/${number}/history`, { employeeId: as });

async function rowsOf(table: string, number: string) {
  const { rows } = await admin.query(
    `SELECT x.* FROM ${table} x JOIN support_ticket t ON t.id = x.ticket_id
      WHERE t.number = $1 ORDER BY x.id`,
    [number],
  );

  return rows as Record<string, unknown>[];
}

const statusOf = async (number: string) =>
  (await admin.query('SELECT status FROM support_ticket WHERE number = $1', [number])).rows[0]
    .status as string;

const nameOf = async (id: string) =>
  (
    await admin.query(`SELECT first_name || ' ' || last_name AS name FROM employee WHERE id = $1`, [
      id,
    ])
  ).rows[0].name as string;

describe('moving a request on', () => {
  it('starts work on an Assigned request, answering with it as it now stands', async () => {
    const number = await raise();
    const before = await versionOf(number);

    const page = await moved(await move(number, 'IN_PROGRESS'));

    expect(page.status).toBe('IN_PROGRESS');
    expect(page.version).toBeGreaterThan(before);
    expect((await rowsOf('support_status_change', number)).at(-1)).toMatchObject({
      from_status: 'ASSIGNED',
      to_status: 'IN_PROGRESS',
      changed_by: people.teamLead,
      changed_as: 'AGENT',
      note: null,
    });
  });

  it('asks the employee, sending what is asked as a public reply with the move', async () => {
    const number = await raise();
    await moved(await move(number, 'IN_PROGRESS'));

    const page = await moved(
      await move(number, 'WAITING_ON_EMPLOYEE', { message: '  Which version of Outlook?  ' }),
    );

    expect(page.status).toBe('WAITING_ON_EMPLOYEE');
    expect(await rowsOf('support_message', number)).toMatchObject([
      {
        author_id: people.teamLead,
        author_as: 'AGENT',
        visibility: 'PUBLIC',
        body: 'Which version of Outlook?',
      },
    ]);

    /* And the requester is shown it. */
    const theirs = await app.send('GET', `/api/support/requests/${number}`, {
      employeeId: people.hrOfficer,
    });
    expect(((await theirs.json()) as Page).messages.map((one) => one.body)).toEqual([
      'Which version of Outlook?',
    ]);
  });

  it('needs what is asked of the employee, and no more than a message holds', async () => {
    const number = await raise();
    await moved(await move(number, 'IN_PROGRESS'));

    for (const message of [undefined, '', '   ', 7, 'x'.repeat(5001)]) {
      expect(
        await refused(await move(number, 'WAITING_ON_EMPLOYEE', { message }), 400),
      ).toMatchObject({ field: 'message' });
    }
    expect(await statusOf(number)).toBe('IN_PROGRESS');
    expect(await rowsOf('support_message', number)).toEqual([]);
  });

  it('resumes work from Waiting on Employee and from On Hold', async () => {
    const number = await raise();
    await moved(await move(number, 'IN_PROGRESS'));
    await moved(await move(number, 'WAITING_ON_EMPLOYEE', { message: 'Which version?' }));

    expect((await moved(await move(number, 'IN_PROGRESS'))).status).toBe('IN_PROGRESS');

    /* On hold as #332 will put it there. */
    await admin.query(
      `UPDATE support_ticket SET status = 'ON_HOLD', on_hold_reason = 'Waiting on the vendor'
        WHERE number = $1`,
      [number],
    );
    expect((await moved(await move(number, 'IN_PROGRESS'))).status).toBe('IN_PROGRESS');
  });

  it('is an admin’s to make too, as an admin', async () => {
    const number = await raise();

    await moved(await move(number, 'IN_PROGRESS', { as: people.ceo }));

    expect((await rowsOf('support_status_change', number)).at(-1)).toMatchObject({
      to_status: 'IN_PROGRESS',
      changed_by: people.ceo,
      changed_as: 'ADMIN',
    });
  });

  it('refuses any move the workspace does not make from where it stands', async () => {
    const unrouted = await raise(people.hrOfficer, false);
    const assigned = await raise();
    const working = await raise();
    await moved(await move(working, 'IN_PROGRESS'));

    for (const [number, to, as] of [
      [unrouted, 'IN_PROGRESS', people.ceo],
      [assigned, 'WAITING_ON_EMPLOYEE', people.teamLead],
      [assigned, 'ASSIGNED', people.teamLead],
      [working, 'IN_PROGRESS', people.teamLead],
      [working, 'ON_HOLD', people.teamLead],
      [working, 'RESOLVED', people.teamLead],
      [working, 'CLOSED', people.teamLead],
      [working, 'NEW', people.teamLead],
    ] as const) {
      const before = await statusOf(number);

      expect(
        (await refused(await move(number, to, { as, message: 'Which version?' }), 409)).error,
      ).toBe('SupportBadMove');
      expect(await statusOf(number)).toBe(before);
    }
    expect(await rowsOf('support_message', assigned)).toEqual([]);
  });

  it('needs a status it knows and the version they saw, each named', async () => {
    const number = await raise();

    expect(await refused(await move(number, 'STARTED'), 400)).toMatchObject({ field: 'toStatus' });
    expect(
      await refused(
        await app.send(
          'POST',
          `/api/support/requests/${number}/status`,
          { employeeId: people.teamLead },
          { toStatus: 'IN_PROGRESS' },
        ),
        400,
      ),
    ).toMatchObject({ field: 'version' });
    expect(await statusOf(number)).toBe('ASSIGNED');
  });

  it('of two at once, moves it once and tells the second where it stands', async () => {
    const number = await raise();
    const seen = await versionOf(number);

    await moved(await move(number, 'IN_PROGRESS', { version: seen }));

    expect(
      await refused(await move(number, 'IN_PROGRESS', { as: people.ceo, version: seen }), 409),
    ).toEqual({
      error: 'SupportRequestChanged',
      message:
        'This request changed while you had it open, so nothing was changed. It is In Progress now.',
    });
    expect(
      (await rowsOf('support_status_change', number)).filter(
        (one) => one.to_status === 'IN_PROGRESS',
      ),
    ).toHaveLength(1);
  });
});

describe('its history', () => {
  it('is every move, oldest first, with who made each and as what', async () => {
    const number = await raise();
    await moved(await move(number, 'IN_PROGRESS'));
    await moved(await move(number, 'WAITING_ON_EMPLOYEE', { message: 'Which version?' }));

    const response = await history(number);
    expect(response.status).toBe(200);
    const { changes } = (await response.json()) as {
      changes: { from: string | null; to: string; by: string | null; as: string; at: string }[];
    };

    expect(changes.map(({ from, to, by, as }) => ({ from, to, by, as }))).toEqual([
      { from: null, to: 'NEW', by: await nameOf(people.hrOfficer), as: 'EMPLOYEE' },
      { from: 'NEW', to: 'ASSIGNED', by: await nameOf(people.ceo), as: 'ADMIN' },
      { from: 'ASSIGNED', to: 'IN_PROGRESS', by: await nameOf(people.teamLead), as: 'AGENT' },
      {
        from: 'IN_PROGRESS',
        to: 'WAITING_ON_EMPLOYEE',
        by: await nameOf(people.teamLead),
        as: 'AGENT',
      },
    ]);
    expect(changes.every((one) => !Number.isNaN(Date.parse(one.at)))).toBe(true);
    expect((await history(number, people.ceo)).status).toBe(200);
  });
});

describe('who may move it, or read its history', () => {
  it('is its agent and any admin; nobody else learns whether there is such a request', async () => {
    const number = await raise();
    /* The admin's own, routed to the team lead: they read it as its requester. */
    const theirOwn = await raise(people.ceo);

    const body = await refused(await move('SUP-2026-999999', 'IN_PROGRESS', { version: 0 }), 404);
    for (const [on, as] of [
      [number, people.hrOfficer],
      [number, people.officer],
      [number, people.engineer],
      [theirOwn, people.ceo],
    ] as const) {
      expect(await refused(await move(on, 'IN_PROGRESS', { as }), 404)).toEqual(body);
      expect(await refused(await history(on, as), 404)).toEqual(body);
    }
    expect(await refused(await history('SUP-2026-999999'), 404)).toEqual(body);
    expect(denials.entries.length).toBeGreaterThan(0);
    expect(await statusOf(number)).toBe('ASSIGNED');
    expect(await statusOf(theirOwn)).toBe('ASSIGNED');
  });
});
