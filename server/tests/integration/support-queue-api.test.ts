import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { recordingDenials } from '../support/recording-denials.js';
import { A_PDF } from '../support/sample-files.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';

/**
 * The incoming queue, over HTTP against a real database. #325, Support SRS SUP 08 to SUP 10,
 * SUP 26, TDD 7.
 */

const testDatabaseUrl = await databaseForThisFile();
const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
let typeId: string;

interface Queue {
  unrouted: number;
  oldestSince: string | null;
  returned: number;
  escalations: number;
  requests: {
    number: string;
    title: string;
    requester: string;
    department: string | null;
    priority: string | null;
    priorityConfirmed: boolean;
    waitingSince: string;
    returned: { by: string; reason: string } | null;
    files: { id: string; name: string }[];
    unread: number;
  }[];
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
  /* The Chief Executive is the admin, and the team lead an agent. */
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'AGENT', $2), ($2, 'ADMIN', $2)`,
    [people.teamLead, people.ceo],
  );
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

/** Raises a request as an employee does, and has it raised that many minutes ago. */
async function raise(
  title: string,
  priority: string | null,
  minutesAgo = 0,
  as = people.officer,
): Promise<string> {
  const response = await app.send(
    'POST',
    '/api/support/requests',
    { employeeId: as },
    { requestTypeId: typeId, title, description: 'It happens every day.', priority },
  );
  expect(response.status).toBe(201);
  const { number } = (await response.json()) as { number: string };
  await admin.query(
    `UPDATE support_ticket SET created_at = now() - make_interval(mins => $1) WHERE number = $2`,
    [minutesAgo, number],
  );

  return number;
}

async function assign(number: string) {
  await admin.query(
    `UPDATE support_ticket
        SET status = 'ASSIGNED', assigned_agent_id = $1, priority_confirmed = true, returned = false
      WHERE number = $2`,
    [people.teamLead, number],
  );
}

/** Hands a request back, as #330 will. */
async function handBack(number: string, reason: string, minutesAgo = 0) {
  await admin.query(
    `UPDATE support_ticket SET status = 'NEW', assigned_agent_id = NULL, returned = true
      WHERE number = $1`,
    [number],
  );
  await admin.query(
    `INSERT INTO support_routing_event (ticket_id, kind, from_agent_id, reason, by_id, at)
     SELECT id, 'RETURNED', $2, $3, $2, now() - make_interval(mins => $4)
       FROM support_ticket WHERE number = $1`,
    [number, people.teamLead, reason, minutesAgo],
  );
}

function write(number: string, body: string, as: string, visibility = 'PUBLIC') {
  return app.send(
    'POST',
    `/api/support/requests/${number}/messages`,
    { employeeId: as },
    { body, visibility },
  );
}

const ask = (as: string, sysAdmin = false) =>
  app.send('GET', '/api/support/queue/incoming', { employeeId: as, sysAdmin });

async function queue(as = people.ceo): Promise<Queue> {
  const response = await ask(as);
  expect(response.status).toBe(200);

  return (await response.json()) as Queue;
}

const titles = ({ requests }: Queue) => requests.map((one) => one.title);

/** Minutes, rounded, so the time a test takes does not count. */
const minutesSince = (iso: string | null) =>
  Math.round((Date.now() - Date.parse(iso ?? '')) / 60_000);

describe('the incoming queue', () => {
  it('is empty, with nothing waiting, before anything is raised', async () => {
    expect(await queue()).toEqual({
      unrouted: 0,
      oldestSince: null,
      returned: 0,
      escalations: 0,
      requests: [],
    });
  });

  it('puts each request in its place: most urgent, then longest waiting (SUP 08)', async () => {
    await raise('Low, old', 'LOW', 300);
    await raise('High, new', 'HIGH', 5);
    await raise('None suggested, older', null, 400);
    await raise('Critical', 'CRITICAL', 1);
    await raise('High, old', 'HIGH', 60);
    await raise('Medium', 'MEDIUM', 90);

    /* With none suggested it waits as Low. */
    expect(titles(await queue())).toEqual([
      'Critical',
      'High, old',
      'High, new',
      'Medium',
      'None suggested, older',
      'Low, old',
    ]);
  });

  it('gives all an admin needs to route one (SUP 10)', async () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({
      requestTypeId: typeId,
      title: 'Outlook asks for a password',
      description: 'Since this morning.\nScreenshot attached.',
      priority: 'MEDIUM',
    })) {
      form.append(name, value);
    }
    form.append('files', new File([new Uint8Array(A_PDF)], 'screen.pdf'));
    form.append('files', new File(['09:14 failed'], 'outlook.log'));
    await app.send('POST', '/api/support/requests', { employeeId: people.officer }, form);
    /* Kept as it was when they raised it (SUP 03). */
    await admin.query(
      `UPDATE employee SET department_id = (SELECT id FROM department WHERE name = 'Finance')
        WHERE id = $1`,
      [people.officer],
    );

    const [one] = (await queue()).requests;

    expect(one).toEqual({
      number: expect.stringMatching(/^SUP-\d{4}-000001$/) as string,
      title: 'Outlook asks for a password',
      description: 'Since this morning.\nScreenshot attached.',
      requester: 'Adwoa Frimpong',
      department: 'Operations',
      requestType: 'Software',
      priority: 'Medium',
      priorityCode: 'MEDIUM',
      priorityConfirmed: false,
      waitingSince: expect.any(String) as string,
      version: 0,
      returned: null,
      files: [
        {
          id: expect.any(String) as string,
          name: 'screen.pdf',
          contentType: 'application/pdf',
          sizeBytes: A_PDF.length,
        },
        {
          id: expect.any(String) as string,
          name: 'outlook.log',
          contentType: 'text/plain',
          sizeBytes: 12,
        },
      ],
      unread: 0,
    });
    /* And the files it names are the admin's to have. */
    const file = await app.send('GET', `/api/support/attachments/${one.files[0].id}`, {
      employeeId: people.ceo,
    });
    expect(file.status).toBe(200);
  });

  it('says so where no priority was suggested, rather than Low', async () => {
    await raise('None suggested', null, 1);
    await raise('Low', 'LOW');

    expect((await queue()).requests.map((one) => one.priority)).toEqual([null, 'Low']);
  });

  it('counts them, and the oldest is the one that has waited longest (SUP 09)', async () => {
    await raise('Newer', 'CRITICAL', 10);
    await raise('Oldest', 'LOW', 130);
    await assign(await raise('Oldest of all, but routed', 'LOW', 500));

    const seen = await queue();

    expect(seen.unrouted).toBe(2);
    expect(minutesSince(seen.oldestSince)).toBe(130);
    expect(seen.oldestSince).toBe(
      seen.requests.find((one) => one.title === 'Oldest')?.waitingSince,
    );
  });

  it('leaves out what is not New', async () => {
    await raise('New', 'LOW');
    await assign(await raise('Assigned', 'LOW'));
    const done = await raise('Resolved', 'LOW');
    await admin.query(
      `UPDATE support_ticket
          SET status = 'RESOLVED', resolution = 'Done.', resolved_by = $1, resolved_as = 'ADMIN',
              resolved_at = now()
        WHERE number = $2`,
      [people.ceo, done],
    );

    expect(titles(await queue())).toEqual(['New']);
  });

  it('counts what this admin has not read, and never their own', async () => {
    const number = await raise('Printer', 'LOW');
    await write(number, 'It is the one by the door.', people.officer);
    await write(number, 'My own note.', people.ceo, 'INTERNAL');

    expect((await queue()).requests[0].unread).toBe(1);

    const opened = await app.send('GET', `/api/support/requests/${number}`, {
      employeeId: people.ceo,
    });
    const { messages } = (await opened.json()) as { messages: { id: string }[] };
    await app.send(
      'POST',
      `/api/support/requests/${number}/read`,
      { employeeId: people.ceo },
      { messageId: messages[1].id },
    );

    expect((await queue()).requests[0].unread).toBe(0);
  });
});

describe('a request handed back', () => {
  it('is marked with who and why, and waits from then (the user, 21 December 2026)', async () => {
    await raise('Never routed', 'HIGH', 60);
    const number = await raise('Payroll login locked', 'HIGH', 600);
    await assign(number);
    /* Its agent's note, which the admin has not read. */
    await write(number, 'This is payroll’s.', people.teamLead, 'INTERNAL');
    await handBack(number, 'Wrong area.', 25);

    const seen = await queue();

    expect(seen).toMatchObject({ unrouted: 2, returned: 1 });
    /* Raised first, but with the admin for less time. */
    expect(titles(seen)).toEqual(['Never routed', 'Payroll login locked']);
    expect(seen.requests[1]).toMatchObject({
      returned: { by: 'Kofi Boateng', reason: 'Wrong area.' },
      priority: 'High',
      priorityConfirmed: true,
      unread: 1,
    });
    expect(minutesSince(seen.requests[1].waitingSince)).toBe(25);
    expect(minutesSince(seen.oldestSince)).toBe(60);
  });

  it('is marked by the last time only, and not while it is with an agent again', async () => {
    const number = await raise('Payroll', 'HIGH', 600);
    await assign(number);
    await handBack(number, 'Wrong area.', 50);
    await assign(number);

    expect(await queue()).toMatchObject({ unrouted: 0, returned: 0 });

    await handBack(number, 'Still not mine.', 5);
    const [one] = (await queue()).requests;
    expect(one.returned?.reason).toBe('Still not mine.');
    expect(minutesSince(one.waitingSince)).toBe(5);
  });

  it('is never said of the admin’s own request, nor shown by its wait (SUP 26)', async () => {
    const number = await raise('My own', 'HIGH', 600, people.ceo);
    await assign(number);
    await write(number, 'A note about them.', people.teamLead, 'INTERNAL');
    await handBack(number, 'Not telling them why.', 5);

    const text = await (await ask(people.ceo)).text();
    const seen = JSON.parse(text) as Queue;

    expect(text).not.toContain('Not telling them why.');
    expect(seen).toMatchObject({ unrouted: 1, returned: 0 });
    expect(seen.requests[0]).toMatchObject({ returned: null, unread: 0 });
    expect(minutesSince(seen.requests[0].waitingSince)).toBe(600);
  });
});

describe('escalation requests', () => {
  it('are counted until an admin acts, and stay with their agent (SUP 24)', async () => {
    const number = await raise('VPN', 'HIGH');
    const own = await raise('My own', 'HIGH', 0, people.ceo);
    for (const one of [number, own]) {
      await assign(one);
      await admin.query(
        `INSERT INTO support_routing_event (ticket_id, kind, reason, by_id)
         SELECT id, 'ESCALATION', 'Needs the vendor.', $2 FROM support_ticket WHERE number = $1`,
        [one, people.teamLead],
      );
    }

    /* Never the one on the admin's own request (SUP 26). */
    expect(await queue()).toMatchObject({ unrouted: 0, escalations: 1, requests: [] });

    await admin.query('UPDATE support_routing_event SET handled_at = now()');
    expect((await queue()).escalations).toBe(0);
  });
});

describe('who sees the incoming queue', () => {
  it('is admins only: not an agent, an employee or a System Administrator', async () => {
    await raise('VPN', 'HIGH');

    for (const response of [
      await ask(people.teamLead),
      await ask(people.officer),
      await ask(people.officer, true),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('VPN');
    }
    expect(denials.entries.map((one) => one.action)).toEqual([
      'workIncoming',
      'workIncoming',
      'workIncoming',
    ]);
  });

  it('ends with the role', async () => {
    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $1, ended_reason = 'REVOKED'
        WHERE role = 'ADMIN'`,
      [people.ceo],
    );

    expect((await ask(people.ceo)).status).toBe(404);
  });
});

/* ------------------------------------------------------------------- my queue, #327 */

interface Mine {
  requests: {
    number: string;
    title: string;
    priority: string;
    status: string;
    unread: number;
    needsAction: boolean;
  }[];
}

const askMine = (as = people.teamLead) =>
  app.send('GET', '/api/support/queue/mine', { employeeId: as });

async function mine(as = people.teamLead): Promise<Mine['requests']> {
  const response = await askMine(as);
  expect(response.status).toBe(200);

  return ((await response.json()) as Mine).requests;
}

/** Moves a request as #328 will, straight in the table. */
async function moveTo(number: string, status: string) {
  await admin.query(
    `UPDATE support_ticket SET status = $1, on_hold_reason = $2 WHERE number = $3`,
    [status, status === 'ON_HOLD' ? 'Waiting on the vendor' : null, number],
  );
}

/** Routes a request as an admin does, at the priority given. */
async function routeTo(
  number: string,
  priority: string,
  agentId = people.teamLead,
  note: string | undefined = undefined,
) {
  /* As it stands: having it raised minutes ago has moved it on. */
  const { version } = (
    await admin.query('SELECT version FROM support_ticket WHERE number = $1', [number])
  ).rows[0] as { version: number };
  const response = await app.send(
    'POST',
    `/api/support/requests/${number}/route`,
    { employeeId: people.ceo },
    { agentId, priority, version, note },
  );
  expect(response.status).toBe(200);
}

describe('my queue', () => {
  it('is every request routed to the agent and not Closed, most urgent then oldest', async () => {
    const low = await raise('Low and oldest', null, 90);
    const high = await raise('High and newer', null, 10);
    const highOld = await raise('High and older', null, 30);
    const closed = await raise('Closed', null, 5);
    const elsewhere = await raise('Somebody else’s', null, 5);
    await raise('Still New', null, 5);
    await routeTo(low, 'LOW');
    await routeTo(high, 'HIGH');
    await routeTo(highOld, 'HIGH');
    await routeTo(closed, 'CRITICAL');
    await moveTo(closed, 'IN_PROGRESS');
    await admin.query(
      `UPDATE support_ticket SET status = 'RESOLVED', resolution = 'Done', resolved_by = $1,
              resolved_as = 'AGENT', resolved_at = now() WHERE number = $2`,
      [people.teamLead, closed],
    );
    await admin.query(
      `UPDATE support_ticket SET status = 'CLOSED', resolution = 'Done', resolved_by = $2,
              resolved_as = 'AGENT', resolved_at = now(), closed_at = now(),
              closed_by_kind = 'EMPLOYEE' WHERE number = $1`,
      [closed, people.teamLead],
    );
    await admin.query(
      `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'AGENT', $2)`,
      [people.engineer, people.ceo],
    );
    await routeTo(elsewhere, 'CRITICAL', people.engineer);

    expect(await mine()).toEqual([
      {
        number: highOld,
        title: 'High and older',
        priority: 'High',
        status: 'ASSIGNED',
        unread: 0,
        needsAction: true,
      },
      expect.objectContaining({ number: high }),
      expect.objectContaining({ number: low, priority: 'Low' }),
    ]);
    expect((await mine(people.engineer)).map((one) => one.number)).toEqual([elsewhere]);
  });

  it('needs the agent where it is theirs to move, or something new is on it', async () => {
    const numbers: Record<string, string> = {};
    for (const status of ['ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_EMPLOYEE', 'ON_HOLD']) {
      numbers[status] = await raise(status, null);
      await routeTo(numbers[status], 'MEDIUM');
      if (status !== 'ASSIGNED') {
        await moveTo(numbers[status], 'IN_PROGRESS');
        await moveTo(numbers[status], status);
      }
    }
    const needs = async () =>
      Object.fromEntries((await mine()).map((one) => [one.status, one.needsAction]));

    expect(await needs()).toEqual({
      ASSIGNED: true,
      IN_PROGRESS: true,
      WAITING_ON_EMPLOYEE: false,
      ON_HOLD: false,
    });

    /* The requester answers. */
    await write(numbers.WAITING_ON_EMPLOYEE, 'Here is the screenshot.', people.officer);
    expect(await needs()).toMatchObject({ WAITING_ON_EMPLOYEE: true, ON_HOLD: false });
  });

  it('counts what the agent has not read, notes from an admin included, never their own', async () => {
    const number = await raise('Outlook', null);
    await routeTo(number, 'LOW', people.teamLead, 'Try client 5.2 first.');
    await write(number, 'It happens on my phone too.', people.officer);
    await write(number, 'Which router?', people.teamLead);

    const [one] = await mine();
    expect(one.unread).toBe(2);

    const page = (await (
      await app.send('GET', `/api/support/requests/${number}`, { employeeId: people.teamLead })
    ).json()) as { messages: { id: string }[] };
    await app.send(
      'POST',
      `/api/support/requests/${number}/read`,
      { employeeId: people.teamLead },
      { messageId: page.messages.at(-1)?.id },
    );
    expect((await mine())[0].unread).toBe(0);
  });

  it('is agents only, and somebody whose role has ended has none', async () => {
    for (const as of [people.officer, people.ceo]) {
      expect((await askMine(as)).status).toBe(404);
    }

    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_reason = 'REVOKED'
        WHERE employee_id = $1 AND role = 'AGENT'`,
      [people.teamLead],
    );
    expect((await askMine()).status).toBe(404);
  });
});
