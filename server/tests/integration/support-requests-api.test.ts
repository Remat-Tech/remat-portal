import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';
import { recordingDenials } from '../support/recording-denials.js';

/**
 * Raising a request, over HTTP against a real database. #319, Support SRS SUP 01 to SUP 06,
 * TDD 11.
 *
 * Mounted as app.ts mounts it, by ../support/support-app.ts.
 */

const testDatabaseUrl = await databaseForThisFile();

const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;

interface Form {
  requester: {
    employeeId: string;
    name: string;
    department: string;
    email: string;
    phone: string | null;
  };
  types: { id: string; name: string }[];
  priorities: { code: string; label: string; meaning: string; rank: number }[] | null;
}

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();

  app = await startSupportApp(db, denials);
});

beforeEach(async () => {
  /* The seed empties employee with CASCADE; the types are not the seed's, so they are put back
     here, as support-setup-api.test.ts does. */
  people = (await seed(admin)) as Record<string, string>;
  await admin.query('TRUNCATE support_request_type RESTART IDENTITY CASCADE');
  await admin.query(
    `INSERT INTO support_request_type (name, sort) VALUES
       ('Hardware', 1), ('Software', 2), ('Network / VPN', 3), ('Access', 4), ('Other', 5)`,
  );
  await admin.query('UPDATE support_settings SET employee_may_suggest_priority = true');
  /* So that each test's first request is 000001. The counter is no table's child. */
  await admin.query('TRUNCATE support_ticket_counter');
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

async function formFor(employeeId: string): Promise<Form> {
  const response = await app.send('GET', '/api/support/requests/new', { employeeId });
  expect(response.status).toBe(200);

  return (await response.json()) as Form;
}

describe('the New request form', () => {
  it('names whoever asks, from their own record, with their work mobile (SUP 02)', async () => {
    expect((await formFor(people.teamLead)).requester).toEqual({
      employeeId: people.teamLead,
      name: 'Kofi Boateng',
      department: 'Operations',
      email: 'kofi.boateng@rematholdings.com',
      phone: '024 555 0110',
    });
  });

  it('gives no phone for somebody who has not given one', async () => {
    const { requester } = await formFor(people.officer);

    expect(requester.name).toBe('Adwoa Frimpong');
    expect(requester.phone).toBeNull();
  });

  it('is anybody’s, with no support role, and refuses nobody (SUP 62)', async () => {
    await formFor(people.officer);

    expect(denials.entries).toEqual([]);
  });

  it('shows the department they are in now', async () => {
    await admin.query(
      `UPDATE employee SET department_id = (SELECT id FROM department WHERE name = 'Finance')
        WHERE id = $1`,
      [people.officer],
    );

    expect((await formFor(people.officer)).requester.department).toBe('Finance');
  });

  it('offers the types the admin offers, in their order, and no retired one (SUP 04, SUP 50)', async () => {
    await admin.query(`UPDATE support_request_type SET sort = 0 WHERE name = 'Access'`);
    await admin.query(`UPDATE support_request_type SET retired_at = now() WHERE name = 'Other'`);

    const { types } = await formFor(people.officer);

    expect(types.map((one) => one.name)).toEqual([
      'Access',
      'Hardware',
      'Software',
      'Network / VPN',
    ]);
    expect(Object.keys(types[0]).sort()).toEqual(['id', 'name']);
  });

  it('offers each priority with what it means, most urgent first (SUP 05)', async () => {
    await admin.query(
      `UPDATE support_priority SET meaning = 'Nothing works.' WHERE code = 'CRITICAL'`,
    );

    const { priorities } = await formFor(people.officer);

    expect(priorities?.map((one) => one.code)).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
    expect(priorities?.[0]).toEqual({
      code: 'CRITICAL',
      label: 'Critical',
      meaning: 'Nothing works.',
      rank: 1,
    });
  });

  it('offers no priority where the admin has turned suggesting off (SUP 52)', async () => {
    await admin.query('UPDATE support_settings SET employee_may_suggest_priority = false');

    expect((await formFor(people.officer)).priorities).toBeNull();
  });
});

/* ------------------------------------------------------------------- raising one */

interface Raised {
  number: string;
  status: string;
  requestType: string;
}

interface Ticket {
  id: string;
  number: string;
  requester_id: string;
  requester_department: string | null;
  request_type_id: string;
  title: string;
  description: string;
  priority_suggested: string | null;
  priority: string;
  priority_confirmed: boolean;
  status: string;
  assigned_agent_id: string | null;
}

async function typeIdOf(name: string): Promise<string> {
  return (await admin.query('SELECT id FROM support_request_type WHERE name = $1', [name])).rows[0]
    .id;
}

async function raise(body: Record<string, unknown>, as = people.officer) {
  return app.send('POST', '/api/support/requests', { employeeId: as }, body);
}

async function aRequest(overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    requestTypeId: await typeIdOf('Network / VPN'),
    title: 'Laptop VPN disconnects every few minutes',
    description: 'When I work from home the VPN drops roughly every five minutes.',
    priority: 'HIGH',
    ...overrides,
  };
}

async function ticket(number: string): Promise<Ticket> {
  return (await admin.query('SELECT * FROM support_ticket WHERE number = $1', [number])).rows[0];
}

const YEAR = new Date().getUTCFullYear();

describe('raising a request', () => {
  it('raises it as New, with a number, the requester, their department and what they wrote (SUP 06)', async () => {
    const response = await raise(await aRequest());

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      number: `SUP-${String(YEAR)}-000001`,
      status: 'NEW',
      requestType: 'Network / VPN',
    });

    expect(await ticket(`SUP-${String(YEAR)}-000001`)).toMatchObject({
      requester_id: people.officer,
      requester_department: 'Operations',
      request_type_id: await typeIdOf('Network / VPN'),
      title: 'Laptop VPN disconnects every few minutes',
      description: 'When I work from home the VPN drops roughly every five minutes.',
      priority_suggested: 'HIGH',
      priority: 'HIGH',
      priority_confirmed: false,
      status: 'NEW',
      assigned_agent_id: null,
    });
  });

  it('numbers each one after the last', async () => {
    await raise(await aRequest());
    const second = (await (await raise(await aRequest(), people.teamLead)).json()) as Raised;

    expect(second.number).toBe(`SUP-${String(YEAR)}-000002`);
  });

  it('records who raised it, as an employee, in its history (SUP 21)', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;
    const { id } = await ticket(number);

    expect(
      (
        await admin.query(
          `SELECT from_status, to_status, note, changed_by, changed_as
             FROM support_status_change WHERE ticket_id = $1`,
          [id],
        )
      ).rows,
    ).toEqual([
      {
        from_status: null,
        to_status: 'NEW',
        note: null,
        changed_by: people.officer,
        changed_as: 'EMPLOYEE',
      },
    ]);
  });

  it('is Low, unconfirmed, with nothing suggested, where no priority is chosen', async () => {
    const { number } = (await (await raise(await aRequest({ priority: null }))).json()) as Raised;

    expect(await ticket(number)).toMatchObject({
      priority_suggested: null,
      priority: 'LOW',
      priority_confirmed: false,
    });
  });

  it('takes who is asking from their record, whatever the form says (SUP 02)', async () => {
    const response = await raise(
      await aRequest({
        requesterId: people.teamLead,
        requester_id: people.teamLead,
        requesterDepartment: 'Executive',
        department: 'Executive',
        name: 'Somebody Else',
      }),
    );
    const { number } = (await response.json()) as Raised;

    expect(await ticket(number)).toMatchObject({
      requester_id: people.officer,
      requester_department: 'Operations',
    });
  });

  it('keeps the department they were in when they raised it (SUP 03)', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;

    await admin.query(
      `UPDATE employee SET department_id = (SELECT id FROM department WHERE name = 'Finance')
        WHERE id = $1`,
      [people.officer],
    );

    expect((await ticket(number)).requester_department).toBe('Operations');
  });

  it('trims what was written', async () => {
    const { number } = (await (
      await raise(await aRequest({ title: '  Printer gone  ', description: '\n It is gone. \n' }))
    ).json()) as Raised;

    expect(await ticket(number)).toMatchObject({
      title: 'Printer gone',
      description: 'It is gone.',
    });
  });

  it('drops a priority suggested once the admin has turned suggesting off (SUP 52)', async () => {
    await admin.query('UPDATE support_settings SET employee_may_suggest_priority = false');

    const { number } = (await (await raise(await aRequest())).json()) as Raised;

    expect(await ticket(number)).toMatchObject({ priority_suggested: null, priority: 'LOW' });
  });
});

describe('a request that cannot be raised', () => {
  it.each([
    ['no type', { requestTypeId: undefined }, 'requestTypeId', 'Choose what the request is about.'],
    ['an empty type', { requestTypeId: '' }, 'requestTypeId', 'Choose what the request is about.'],
    [
      'a type that does not exist',
      { requestTypeId: '999999' },
      'requestTypeId',
      'That request type is not offered any more. Choose another.',
    ],
    ['no title', { title: undefined }, 'title', 'Give the request a short title.'],
    ['a blank title', { title: '   ' }, 'title', 'Give the request a short title.'],
    [
      'a title over 160 characters',
      { title: 'x'.repeat(161) },
      'title',
      "Keep the title to 160 characters. The detail goes in what's happening.",
    ],
    [
      'no description',
      { description: '' },
      'description',
      "Say what's happening, in your own words.",
    ],
    [
      'a description over 5,000 characters',
      { description: 'x'.repeat(5001) },
      'description',
      "Keep what's happening to 5,000 characters.",
    ],
    [
      'a priority that does not exist',
      { priority: 'URGENT' },
      'priority',
      'Choose one of the priorities, or none.',
    ],
  ])('is refused with %s, naming the box to fix', async (_name, change, field, message) => {
    const response = await raise(await aRequest(change));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'InvalidSupportRequest', message, field });
    expect((await admin.query('SELECT count(*)::int AS n FROM support_ticket')).rows[0].n).toBe(0);
  });

  it('is refused for a type retired since the form was opened', async () => {
    const body = await aRequest();
    await admin.query(
      `UPDATE support_request_type SET retired_at = now() WHERE name = 'Network / VPN'`,
    );

    const response = await raise(body);

    expect(response.status).toBe(400);
    expect(((await response.json()) as { field: string }).field).toBe('requestTypeId');
  });

  it('takes exactly 160 characters of title and 5,000 of description', async () => {
    const response = await raise(
      await aRequest({ title: 'x'.repeat(160), description: 'y'.repeat(5000) }),
    );

    expect(response.status).toBe(201);
  });
});

/* ------------------------------------------------------------- reading one back */

async function glance(number: string, as = people.officer, sysAdmin = false) {
  return app.send('GET', `/api/support/requests/${number}`, { employeeId: as, sysAdmin });
}

describe('a request read back by its number, for its confirmation (#320)', () => {
  it('gives its requester the number, the status and the type, and refuses nobody', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;

    const response = await glance(number);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      number,
      status: 'NEW',
      requestType: 'Network / VPN',
      reading: 'REQUESTER',
    });
    expect(denials.entries).toEqual([]);
  });

  it('says where it stands now, once it has moved on (the user, 17 December 2026)', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;
    await admin.query(
      `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'AGENT', $2)`,
      [people.teamLead, people.ceo],
    );
    await admin.query(
      `UPDATE support_ticket
          SET status = 'ASSIGNED', assigned_agent_id = $1, priority_confirmed = true
        WHERE number = $2`,
      [people.teamLead, number],
    );

    expect(((await (await glance(number)).json()) as Raised).status).toBe('ASSIGNED');
  });

  it('names its type as the admin names it now, retired or not', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;
    await admin.query(
      `UPDATE support_request_type SET name = 'Network', retired_at = now()
        WHERE name = 'Network / VPN'`,
    );

    expect(((await (await glance(number)).json()) as Raised).requestType).toBe('Network');
  });

  it('is not found for anybody else, a System Administrator too, as for no request (SUP 65)', async () => {
    const { number } = (await (await raise(await aRequest())).json()) as Raised;

    const nobodys = await glance(`SUP-${String(YEAR)}-000999`);
    const colleague = await glance(number, people.teamLead);
    const sysAdmin = await glance(number, people.ceo, true);

    expect(nobodys.status).toBe(404);
    expect(colleague.status).toBe(404);
    expect(sysAdmin.status).toBe(404);
    const answer = await nobodys.json();
    expect(await colleague.json()).toEqual(answer);
    expect(await sysAdmin.json()).toEqual(answer);
    expect(denials.entries.map((one) => [one.action, one.because])).toEqual([
      ['seeRequest', 'no such request'],
      ['seeRequest', 'not their request'],
      ['seeRequest', 'not their request'],
    ]);
  });

  it('leaves the New request form where it was', async () => {
    expect((await formFor(people.officer)).requester.employeeId).toBe(people.officer);
  });
});

/* ------------------------------------------------------------------ my requests */

interface Mine {
  requester: Form['requester'];
  requests: {
    number: string;
    title: string;
    requestType: string;
    priority: string | null;
    status: string;
    createdAt: string;
    updatedAt: string;
    unread: number;
    waitingOn: string | null;
    resolution: string | null;
  }[];
}

async function mine(as = people.officer): Promise<Mine> {
  const response = await app.send('GET', '/api/support/requests/mine', { employeeId: as });
  expect(response.status).toBe(200);

  return (await response.json()) as Mine;
}

async function raised(overrides: Record<string, unknown> = {}, as = people.officer) {
  return ((await (await raise(await aRequest(overrides), as)).json()) as Raised).number;
}

/** A message on a request, written straight in, as the conversation (#322) will write it. */
async function message(
  number: string,
  author: string,
  as: 'EMPLOYEE' | 'AGENT' | 'ADMIN',
  visibility: 'PUBLIC' | 'INTERNAL' = 'PUBLIC',
  at = 'now()',
): Promise<string> {
  return (
    await admin.query(
      `INSERT INTO support_message (ticket_id, author_id, author_as, visibility, body, created_at)
       SELECT id, $2, $3, $4, 'A message.', ${at} FROM support_ticket WHERE number = $1
       RETURNING id`,
      [number, author, as, visibility],
    )
  ).rows[0].id;
}

/** Assigns a request to the team lead, as an agent, and moves it on to `status`. */
async function moveOn(number: string, status: 'ASSIGNED' | 'IN_PROGRESS' | 'WAITING_ON_EMPLOYEE') {
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'AGENT', $2)
     ON CONFLICT DO NOTHING`,
    [people.teamLead, people.ceo],
  );
  await admin.query(
    `UPDATE support_ticket
        SET status = 'ASSIGNED', assigned_agent_id = $1, priority_confirmed = true
      WHERE number = $2`,
    [people.teamLead, number],
  );
  /* One step at a time, as the status graph allows (SUP 18). */
  if (status !== 'ASSIGNED') {
    await admin.query(`UPDATE support_ticket SET status = 'IN_PROGRESS' WHERE number = $1`, [
      number,
    ]);
  }
  if (status === 'WAITING_ON_EMPLOYEE') {
    await admin.query(
      `UPDATE support_ticket SET status = 'WAITING_ON_EMPLOYEE' WHERE number = $1`,
      [number],
    );
  }
}

describe('my requests (#321)', () => {
  it('names who is asking, from their record, and lists their requests newest first', async () => {
    const first = await raised({ title: 'First' });
    const second = await raised({ title: 'Second' });

    const { requester, requests } = await mine();

    expect(requester).toMatchObject({ employeeId: people.officer, name: 'Adwoa Frimpong' });
    expect(requests.map((one) => one.number)).toEqual([second, first]);
    expect(requests[0]).toMatchObject({
      title: 'Second',
      requestType: 'Network / VPN',
      priority: 'High',
      status: 'NEW',
      unread: 0,
      waitingOn: null,
      resolution: null,
    });
    expect(requests[0].updatedAt).toBe(requests[0].createdAt);
    expect(denials.entries).toEqual([]);
  });

  it('shows nobody else’s requests (SUP 64)', async () => {
    await raised({}, people.teamLead);

    expect((await mine()).requests).toEqual([]);
  });

  it('shows the confirmed priority, else the one suggested, else none', async () => {
    const none = await raised({ priority: null });
    const suggested = await raised({ priority: 'MEDIUM' });
    const confirmed = await raised({ priority: 'MEDIUM' });
    await admin.query(
      `UPDATE support_ticket SET priority = 'CRITICAL', priority_confirmed = true
        WHERE number = $1`,
      [confirmed],
    );

    const priorities = Object.fromEntries(
      (await mine()).requests.map((one) => [one.number, one.priority]),
    );

    expect(priorities).toEqual({ [none]: null, [suggested]: 'Medium', [confirmed]: 'Critical' });
  });

  it('is last updated at its latest public message, never at an internal note (TDD 7)', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await message(number, people.teamLead, 'AGENT', 'PUBLIC', `now() + interval '1 hour'`);
    await message(number, people.teamLead, 'AGENT', 'INTERNAL', `now() + interval '2 hours'`);

    const [one] = (await mine()).requests;

    expect(new Date(one.updatedAt).getTime() - new Date(one.createdAt).getTime()).toBeGreaterThan(
      59 * 60 * 1000,
    );
    expect(new Date(one.updatedAt).getTime() - new Date(one.createdAt).getTime()).toBeLessThan(
      61 * 60 * 1000,
    );
  });

  it('counts public messages from others past where they last read, and no internal note', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    const read = await message(number, people.teamLead, 'AGENT');
    await message(number, people.officer, 'EMPLOYEE');
    await message(number, people.teamLead, 'AGENT');
    await message(number, people.teamLead, 'AGENT');
    await message(number, people.teamLead, 'AGENT', 'INTERNAL');

    expect((await mine()).requests[0].unread).toBe(4 - 1);

    await admin.query(
      `INSERT INTO support_read (ticket_id, reader_id, last_message_id)
       SELECT id, $2, $3 FROM support_ticket WHERE number = $1`,
      [number, people.officer, read],
    );

    expect((await mine()).requests[0].unread).toBe(2);
  });

  it('names the agent while it waits on them, and says what was done once resolved', async () => {
    const waiting = await raised();
    await moveOn(waiting, 'WAITING_ON_EMPLOYEE');
    const resolved = await raised();
    await admin.query(
      `UPDATE support_ticket
          SET status = 'RESOLVED', resolution = 'Re-added the printer.', resolved_by = $1,
              resolved_as = 'ADMIN', resolved_at = now()
        WHERE number = $2`,
      [people.ceo, resolved],
    );

    const byNumber = Object.fromEntries((await mine()).requests.map((one) => [one.number, one]));

    expect(byNumber[waiting]).toMatchObject({
      status: 'WAITING_ON_EMPLOYEE',
      waitingOn: 'Kofi',
      resolution: null,
    });
    expect(byNumber[resolved]).toMatchObject({
      status: 'RESOLVED',
      waitingOn: null,
      resolution: 'Re-added the printer.',
    });
  });
});

/* --------------------------------------------------- one request's conversation */

interface Page {
  number: string;
  status: string;
  requestType: string;
  title: string;
  description: string;
  priority: string | null;
  createdAt: string;
  requester: string;
  reading: string;
  messages: {
    id: string;
    author: string;
    mine: boolean;
    internal: boolean;
    body: string;
    at: string;
    isNew: boolean;
  }[];
}

async function page(number: string, as = people.officer): Promise<Page> {
  const response = await glance(number, as);
  expect(response.status).toBe(200);

  return (await response.json()) as Page;
}

async function reply(number: string, body: unknown, as = people.officer) {
  return app.send('POST', `/api/support/requests/${number}/messages`, { employeeId: as }, { body });
}

async function markRead(number: string, messageId: unknown, as = people.officer) {
  return app.send(
    'POST',
    `/api/support/requests/${number}/read`,
    { employeeId: as },
    { messageId },
  );
}

/** Makes the Chief Executive a support admin: with nothing to do with any request here. */
async function anAdmin(): Promise<string> {
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'ADMIN', $1)`,
    [people.ceo],
  );

  return people.ceo;
}

/** Resolves a request, and closes it. */
async function closeIt(number: string) {
  await admin.query(
    `UPDATE support_ticket
        SET status = 'RESOLVED', resolution = 'Done.', resolved_by = $1, resolved_as = 'ADMIN',
            resolved_at = now()
      WHERE number = $2`,
    [people.ceo, number],
  );
  await admin.query(
    `UPDATE support_ticket SET status = 'CLOSED', closed_at = now(), closed_by_kind = 'ADMIN'
      WHERE number = $1`,
    [number],
  );
}

async function messagesKept(): Promise<number> {
  return (await admin.query('SELECT count(*)::int AS n FROM support_message')).rows[0].n;
}

describe('a request’s page (#322)', () => {
  it('gives its details and its conversation in time order, own messages marked', async () => {
    const number = await raised({ priority: 'HIGH' });
    await moveOn(number, 'IN_PROGRESS');
    await reply(number, 'Which router do you have?', people.teamLead);
    await reply(number, 'A TP-Link Archer C6.');

    const seen = await page(number);

    expect(seen).toMatchObject({
      number,
      status: 'IN_PROGRESS',
      requestType: 'Network / VPN',
      requester: 'Adwoa Frimpong',
      department: 'Operations',
      reading: 'REQUESTER',
    });
    expect(seen.title).not.toBe('');
    expect(seen.description).not.toBe('');
    expect(Number.isNaN(Date.parse(seen.createdAt))).toBe(false);
    expect(seen.messages.map(({ author, mine, body }) => [author, mine, body])).toEqual([
      ['Kofi Boateng', false, 'Which router do you have?'],
      ['Adwoa Frimpong', true, 'A TP-Link Archer C6.'],
    ]);
  });

  it('opens for its agent and an admin too, each as what they are to it (SUP 64)', async () => {
    const number = await raised();
    await moveOn(number, 'ASSIGNED');
    const boss = await anAdmin();

    expect((await page(number, people.teamLead)).reading).toBe('AGENT');
    expect((await page(number, boss)).reading).toBe('ADMIN');
    expect(denials.entries).toEqual([]);
  });

  it('is not found for an agent it is not assigned to, on any of its addresses (SUP 65)', async () => {
    const number = await raised();
    const theirs = await raised();
    /* An agent, but of the other request. */
    await moveOn(theirs, 'ASSIGNED');
    const read = await message(number, people.officer, 'EMPLOYEE');

    for (const asked of [number, `SUP-${String(YEAR)}-000999`]) {
      const answers = [
        await glance(asked, people.teamLead),
        await reply(asked, 'Hello?', people.teamLead),
        await markRead(asked, read, people.teamLead),
      ];

      for (const one of answers) {
        expect(one.status).toBe(404);
        expect(((await one.json()) as { error: string }).error).toBe('NotFound');
      }
    }
    expect(await messagesKept()).toBe(1);
  });

  it('is not found for an agent whose role has ended, though it is still theirs', async () => {
    const number = await raised();
    await moveOn(number, 'ASSIGNED');
    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $1, ended_reason = 'REVOKED'`,
      [people.ceo],
    );

    expect((await glance(number, people.teamLead)).status).toBe(404);
  });

  it('never gives its requester an internal note, admin or not (SUP 39, SUP 68)', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await message(number, people.teamLead, 'AGENT', 'INTERNAL');

    expect((await page(number)).messages).toEqual([]);

    await admin.query(
      `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'ADMIN', $2)`,
      [people.officer, people.ceo],
    );
    expect((await page(number)).messages).toEqual([]);
  });
});

describe('a reply (#322)', () => {
  it('is added as what its author is to the request, public, and answers with the page', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    const boss = await anAdmin();

    const response = await reply(number, '  Still dropping.\nEvery five minutes.  ');
    await reply(number, 'On it.', people.teamLead);
    await reply(number, 'Thanks both.', boss);

    expect(response.status).toBe(201);
    expect((await response.json()) as Page).toMatchObject({
      number,
      messages: [{ mine: true, isNew: false, body: 'Still dropping.\nEvery five minutes.' }],
    });
    expect(
      (await admin.query('SELECT author_as, visibility FROM support_message ORDER BY id')).rows,
    ).toEqual([
      { author_as: 'EMPLOYEE', visibility: 'PUBLIC' },
      { author_as: 'AGENT', visibility: 'PUBLIC' },
      { author_as: 'ADMIN', visibility: 'PUBLIC' },
    ]);
  });

  it('goes through though the request has moved on, and shows where it stands now', async () => {
    const number = await raised();
    await moveOn(number, 'WAITING_ON_EMPLOYEE');

    const now = (await (await reply(number, 'Here it is.')).json()) as Page;

    /* A reply moves nothing: the agent does (SRS section 5). */
    expect(now.status).toBe('WAITING_ON_EMPLOYEE');
  });

  it('can be sent while the request is Resolved', async () => {
    const number = await raised();
    await admin.query(
      `UPDATE support_ticket
          SET status = 'RESOLVED', resolution = 'Done.', resolved_by = $1, resolved_as = 'ADMIN',
              resolved_at = now()
        WHERE number = $2`,
      [people.ceo, number],
    );

    expect((await reply(number, 'Thank you.')).status).toBe(201);
  });

  it('is refused from anybody once the request is Closed (the user, 21 December 2026)', async () => {
    const number = await raised();
    await closeIt(number);
    const boss = await anAdmin();

    for (const who of [people.officer, boss]) {
      const response = await reply(number, 'One more thing.', who);

      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toBe('SupportRequestClosed');
    }
    expect(await messagesKept()).toBe(0);
  });

  it.each([
    ['nothing in it', '  \n ', 'Write a reply or attach a file before you send it.'],
    ['no text at all', undefined, 'Write a reply or attach a file before you send it.'],
    ['more than 5,000 characters', 'x'.repeat(5001), 'Keep a reply to 5,000 characters.'],
  ])('is refused with %s', async (_name, body, said) => {
    const number = await raised();

    const response = await reply(number, body);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'InvalidSupportRequest',
      message: said,
      field: 'body',
    });
    expect(await messagesKept()).toBe(0);
  });

  it('takes exactly 5,000 characters', async () => {
    expect((await reply(await raised(), 'x'.repeat(5000))).status).toBe(201);
  });
});

describe('how far a conversation has been read (#322, SUP 42)', () => {
  it('marks a reply new for the other side until they have read it', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await reply(number, 'Which router?', people.teamLead);

    const [question] = (await page(number)).messages;
    expect(question.isNew).toBe(true);
    expect((await mine()).requests[0].unread).toBe(1);

    expect((await markRead(number, question.id)).status).toBe(204);

    expect((await page(number)).messages[0].isNew).toBe(false);
    expect((await mine()).requests[0].unread).toBe(0);

    /* And the other way round: the answer is new to the agent, their own question never is. */
    await reply(number, 'A TP-Link.');
    expect((await page(number, people.teamLead)).messages.map((one) => one.isNew)).toEqual([
      false,
      true,
    ]);
  });

  it('never goes back, and is each reader’s own', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    const first = await message(number, people.teamLead, 'AGENT');
    const second = await message(number, people.teamLead, 'AGENT');

    await markRead(number, second);
    await markRead(number, first);

    expect((await page(number)).messages.map((one) => one.isNew)).toEqual([false, false]);
    expect((await page(number, await anAdmin())).messages.map((one) => one.isNew)).toEqual([
      true,
      true,
    ]);
  });

  it('goes no further than the last message they are shown on that request', async () => {
    const number = await raised();
    const other = await raised();
    await moveOn(number, 'IN_PROGRESS');
    const shown = await message(number, people.teamLead, 'AGENT');
    await message(number, people.teamLead, 'AGENT', 'INTERNAL');
    const elsewhere = await message(other, people.teamLead, 'AGENT');

    await markRead(number, elsewhere);

    expect((await admin.query('SELECT last_message_id FROM support_read')).rows).toEqual([
      { last_message_id: shown },
    ]);
  });

  it('is nothing to remember where nothing has been said, and refuses what is no message', async () => {
    const number = await raised();

    expect((await markRead(number, '1')).status).toBe(204);
    expect((await admin.query('SELECT 1 FROM support_read')).rowCount).toBe(0);
    expect((await markRead(number, 'last')).status).toBe(400);
  });
});

/* --------------------------------------------------------------- internal notes */

async function note(number: string, body: unknown, as = people.teamLead) {
  return app.send(
    'POST',
    `/api/support/requests/${number}/messages`,
    { employeeId: as },
    { body, visibility: 'INTERNAL' },
  );
}

describe('an internal note (#323)', () => {
  const SECRET = 'Same pattern as last week, MTU on home routers.';

  it('is shown to its agent and an admin among the replies, in time order', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await reply(number, 'It drops every five minutes.');

    const response = await note(number, SECRET);
    await reply(number, 'Try client 5.2.', people.teamLead);

    expect(response.status).toBe(201);
    const [, written] = ((await response.json()) as Page).messages;
    expect(written).toMatchObject({ author: 'Kofi', mine: true, internal: true, body: SECRET });

    const seen = (await page(number, await anAdmin())).messages;
    expect(seen.map(({ author, internal, isNew }) => [author, internal, isNew])).toEqual([
      ['Adwoa Frimpong', false, true],
      ['Kofi', true, true],
      ['Kofi Boateng', false, true],
    ]);
  });

  it('can be an admin’s, on a request that is nobody’s yet', async () => {
    const number = await raised();

    expect((await note(number, SECRET, await anAdmin())).status).toBe(201);
    expect((await admin.query('SELECT author_as, visibility FROM support_message')).rows).toEqual([
      { author_as: 'ADMIN', visibility: 'INTERNAL' },
    ]);
  });

  it('never reaches the requester, on any answer they are given (SUP 39)', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await reply(number, 'Which router?', people.teamLead);
    const before = (await mine()).requests[0];
    await note(number, SECRET);
    await note(number, SECRET, await anAdmin());

    const answers = [
      await glance(number),
      await reply(number, 'A TP-Link.'),
      await app.send('GET', '/api/support/requests/mine', { employeeId: people.officer }),
    ];

    for (const one of answers) {
      expect(one.ok).toBe(true);
      expect(await one.text()).not.toContain(SECRET);
    }
    expect((await page(number)).messages.map((one) => one.body)).toEqual([
      'Which router?',
      'A TP-Link.',
    ]);
    /* Nor does its being there show, in the count or anywhere else on the row. */
    expect((await mine()).requests[0].unread).toBe(before.unread);
  });

  it('still never reaches them once they are an admin', async () => {
    const number = await raised();
    await moveOn(number, 'IN_PROGRESS');
    await note(number, SECRET);
    await admin.query(
      `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'ADMIN', $2)`,
      [people.officer, people.ceo],
    );

    expect(await (await glance(number)).text()).not.toContain(SECRET);
    expect((await note(number, 'About myself.', people.officer)).status).toBe(404);
  });

  it('is not the requester’s to write, and answers them as no request would', async () => {
    const number = await raised();

    const theirs = await note(number, SECRET, people.officer);
    const nobodys = await note(`SUP-${String(YEAR)}-000999`, SECRET, people.officer);

    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual(await nobodys.json());
    expect(await messagesKept()).toBe(0);
  });

  it('is refused once the request is Closed, as a reply is', async () => {
    const number = await raised();
    await closeIt(number);

    expect((await note(number, SECRET, await anAdmin())).status).toBe(409);
    expect(await messagesKept()).toBe(0);
  });

  it.each([
    ['with nothing in it', '  ', 'Write a note or attach a file before you add it.'],
    ['over 5,000 characters', 'x'.repeat(5001), 'Keep a note to 5,000 characters.'],
  ])('is refused %s', async (_name, body, said) => {
    const number = await raised();

    const response = await note(number, body, await anAdmin());

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: said, field: 'body' });
  });

  it('is never taken for a public reply when what was sent is unclear', async () => {
    const number = await raised();

    const response = await app.send(
      'POST',
      `/api/support/requests/${number}/messages`,
      { employeeId: await anAdmin() },
      { body: SECRET, visibility: 'internal' },
    );

    expect(response.status).toBe(400);
    expect(await messagesKept()).toBe(0);
  });
});
