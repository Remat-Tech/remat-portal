import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { SupportSetupRepository } from '../../src/apps/support/setup.db.js';
import { type Asker, type SupportApp, startSupportApp } from '../support/support-app.js';
import { recordingDenials } from '../support/recording-denials.js';

/**
 * Request types, priorities and whether employees may suggest one, kept by a support admin, over
 * HTTP against a real database. #318, Support SRS SUP 50 to SUP 52, SUP 72, TDD 11 and 13.
 *
 * Mounted as app.ts mounts it, by ../support/support-app.ts.
 */

const testDatabaseUrl = await databaseForThisFile();

const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
/** The priorities' meanings as the migrations left them, put back before each test. */
let meanings: { code: string; meaning: string }[];

interface Setup {
  types: { id: string; name: string; sort: number; retiredAt: string | null }[];
  priorities: { code: string; label: string; meaning: string; rank: number }[];
  employeesMaySuggestPriority: boolean;
}

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();

  meanings = (await admin.query('SELECT code, meaning FROM support_priority')).rows;
  app = await startSupportApp(db, denials);
});

beforeEach(async () => {
  /* The seed empties employee with CASCADE, which empties support_role and support_ticket. The
     lists are not the seed's, so they are put back here: a TRUNCATE, which no audit or refusal
     trigger sees. */
  people = (await seed(admin)) as Record<string, string>;
  await admin.query('TRUNCATE support_request_type RESTART IDENTITY CASCADE');
  await admin.query(
    `INSERT INTO support_request_type (name, sort) VALUES
       ('Hardware', 1), ('Software', 2), ('Network / VPN', 3), ('Access', 4), ('Other', 5)`,
  );
  for (const one of meanings) {
    await admin.query('UPDATE support_priority SET meaning = $2 WHERE code = $1', [
      one.code,
      one.meaning,
    ]);
  }
  await admin.query('UPDATE support_settings SET employee_may_suggest_priority = true');

  /* The officer is the support admin in these tests. */
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'ADMIN', $2)`,
    [people.officer, people.headOfHr],
  );
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

function supportAdmin(): Asker {
  return { employeeId: people.officer };
}

function send(method: string, path: string, body?: unknown, as: Asker = supportAdmin()) {
  return app.send(method, path, as, body);
}

async function setup(): Promise<Setup> {
  const response = await send('GET', '/api/support/setup');
  expect(response.status).toBe(200);

  return (await response.json()) as Setup;
}

async function typeId(name: string): Promise<string> {
  const found = (await setup()).types.find((one) => one.name === name);
  if (found === undefined) {
    throw new Error(`No type called ${name}`);
  }

  return found.id;
}

/** What the request form will offer (#319): read the way it will read it. */
async function offered(): Promise<string[]> {
  return (await new SupportSetupRepository(db).offeredTypes()).map((one) => one.name);
}

async function auditSince(after: number): Promise<
  {
    action: string;
    entity: string;
    entity_id: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    actor_employee_id: string | null;
  }[]
> {
  return (
    await admin.query(
      `SELECT action, entity, entity_id, before, after, actor_employee_id
         FROM audit_log WHERE id > $1 AND entity LIKE 'support_%' ORDER BY id`,
      [after],
    )
  ).rows;
}

async function lastAuditId(): Promise<number> {
  return Number((await admin.query('SELECT coalesce(max(id), 0) AS id FROM audit_log')).rows[0].id);
}

/* ---------------------------------------------------------------------- the tab */

describe('the Settings tab', () => {
  it('shows the types in the form’s order, the priorities most urgent first, and the setting', async () => {
    const tab = await setup();

    expect(tab.types.map((one) => one.name)).toEqual([
      'Hardware',
      'Software',
      'Network / VPN',
      'Access',
      'Other',
    ]);
    expect(tab.types.every((one) => one.retiredAt === null)).toBe(true);
    expect(tab.priorities.map((one) => [one.code, one.label, one.rank])).toEqual([
      ['CRITICAL', 'Critical', 1],
      ['HIGH', 'High', 2],
      ['MEDIUM', 'Medium', 3],
      ['LOW', 'Low', 4],
    ]);
    expect(tab.priorities.find((one) => one.code === 'LOW')?.meaning).toBe(
      'An inconvenience, a question, a small fault, or something that would be nice to have. ' +
        'I can still work normally.',
    );
    expect(tab.employeesMaySuggestPriority).toBe(true);
  });

  it('is drawn for an admin', async () => {
    const response = await send('GET', '/api/support/me');

    expect(await response.json()).toMatchObject({ setUp: true });
  });
});

/* -------------------------------------------------------------------- request types */

describe('request types', () => {
  it('adds one at the end, and the form offers it straight away', async () => {
    const response = await send('POST', '/api/support/setup/types', { name: '  Printing  ' });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ name: 'Printing', sort: 6, retiredAt: null });
    expect(await offered()).toEqual([
      'Hardware',
      'Software',
      'Network / VPN',
      'Access',
      'Other',
      'Printing',
    ]);
  });

  it('names each once, ignoring case and spaces, retired ones included', async () => {
    const taken = await send('POST', '/api/support/setup/types', { name: ' hardware ' });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: 'SupportTypeNameTaken' });

    await send('POST', `/api/support/setup/types/${await typeId('Other')}/retire`);
    const retiredName = await send('POST', '/api/support/setup/types', { name: 'OTHER' });
    expect(retiredName.status).toBe(409);

    const renamedOnto = await send('PATCH', `/api/support/setup/types/${await typeId('Access')}`, {
      name: 'software',
    });
    expect(renamedOnto.status).toBe(409);
    expect(await renamedOnto.json()).toMatchObject({ error: 'SupportTypeNameTaken' });
  });

  it('renames one, keeping its place', async () => {
    const response = await send('PATCH', `/api/support/setup/types/${await typeId('Access')}`, {
      name: 'Access and accounts',
    });

    expect(response.status).toBe(200);
    expect(((await response.json()) as Setup).types.map((one) => one.name)).toEqual([
      'Hardware',
      'Software',
      'Network / VPN',
      'Access and accounts',
      'Other',
    ]);
  });

  it('moves one up or down a place, and no further than the ends', async () => {
    const network = await typeId('Network / VPN');

    await send('POST', `/api/support/setup/types/${network}/move`, { direction: 'up' });
    await send('POST', `/api/support/setup/types/${network}/move`, { direction: 'up' });
    const atTheTop = await send('POST', `/api/support/setup/types/${network}/move`, {
      direction: 'up',
    });
    expect(atTheTop.status).toBe(200);
    expect(await offered()).toEqual(['Network / VPN', 'Hardware', 'Software', 'Access', 'Other']);

    await send('POST', `/api/support/setup/types/${await typeId('Hardware')}/move`, {
      direction: 'down',
    });
    expect(await offered()).toEqual(['Network / VPN', 'Software', 'Hardware', 'Access', 'Other']);

    const { rows } = await admin.query<{ sort: number }>(
      'SELECT sort FROM support_request_type WHERE retired_at IS NULL ORDER BY sort',
    );
    expect(rows.map((row) => row.sort)).toEqual([1, 2, 3, 4, 5]);
  });

  it('retires one off the form, but not off the requests that used it, and lists it last', async () => {
    const hardware = await typeId('Hardware');
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO support_ticket (requester_id, request_type_id, title, description)
       VALUES ($1, $2, 'The printer is jammed', 'Paper everywhere.') RETURNING id`,
      [people.ceo, hardware],
    );

    const response = await send('POST', `/api/support/setup/types/${hardware}/retire`);
    expect(response.status).toBe(200);

    const tab = (await response.json()) as Setup;
    expect(tab.types.map((one) => [one.name, one.retiredAt !== null])).toEqual([
      ['Software', false],
      ['Network / VPN', false],
      ['Access', false],
      ['Other', false],
      ['Hardware', true],
    ]);
    expect(await offered()).not.toContain('Hardware');

    const onTheRequest = await admin.query<{ name: string }>(
      `SELECT t.name FROM support_ticket r JOIN support_request_type t ON t.id = r.request_type_id
        WHERE r.id = $1`,
      [rows[0].id],
    );
    expect(onTheRequest.rows).toEqual([{ name: 'Hardware' }]);
  });

  it('restores a retired one to the end of the form', async () => {
    const hardware = await typeId('Hardware');
    await send('POST', `/api/support/setup/types/${hardware}/retire`);

    const response = await send('POST', `/api/support/setup/types/${hardware}/restore`);

    expect(response.status).toBe(200);
    expect(await offered()).toEqual(['Software', 'Network / VPN', 'Access', 'Other', 'Hardware']);
  });

  it('keeps when one was first retired, retired twice', async () => {
    const other = await typeId('Other');
    await send('POST', `/api/support/setup/types/${other}/retire`);
    const first = (
      await admin.query('SELECT retired_at FROM support_request_type WHERE id = $1', [other])
    ).rows[0].retired_at as Date;

    await send('POST', `/api/support/setup/types/${other}/retire`);

    const { rows } = await admin.query(
      'SELECT retired_at FROM support_request_type WHERE id = $1',
      [other],
    );
    expect(rows[0].retired_at).toEqual(first);
  });

  it('will not retire the last type on the form', async () => {
    for (const name of ['Hardware', 'Software', 'Network / VPN', 'Access']) {
      await send('POST', `/api/support/setup/types/${await typeId(name)}/retire`);
    }

    const response = await send('POST', `/api/support/setup/types/${await typeId('Other')}/retire`);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'SupportLastTypeOnTheForm',
      message: 'Keep at least one request type on the form. Add or restore another first.',
    });
    expect(await offered()).toEqual(['Other']);
  });

  it('says what to fix in a request that makes no sense', async () => {
    const noName = await send('POST', '/api/support/setup/types', { name: '   ' });
    expect(noName.status).toBe(400);
    expect(await noName.json()).toMatchObject({ error: 'InvalidSupportSetup', field: 'name' });

    const tooLong = await send('POST', '/api/support/setup/types', { name: 'x'.repeat(81) });
    expect(await tooLong.json()).toMatchObject({ field: 'name' });

    const nowhere = await send('POST', `/api/support/setup/types/${await typeId('Other')}/move`, {
      direction: 'sideways',
    });
    expect(await nowhere.json()).toMatchObject({ field: 'direction' });

    for (const path of [
      '/api/support/setup/types/987654321/retire',
      '/api/support/setup/types/987654321/restore',
      '/api/support/setup/types/not-an-id/retire',
    ]) {
      expect((await send('POST', path)).status).toBe(404);
    }
    expect(
      (await send('PATCH', '/api/support/setup/types/987654321', { name: 'Gone' })).status,
    ).toBe(404);
  });
});

/* ----------------------------------------------------------------------- priorities */

describe('priorities', () => {
  it('rewords what one means, its name and place unchanged', async () => {
    const response = await send('PATCH', '/api/support/setup/priorities/HIGH', {
      meaning: '  I cannot do an important part of my job.  ',
    });

    expect(response.status).toBe(200);
    expect(((await response.json()) as Setup).priorities[1]).toEqual({
      code: 'HIGH',
      label: 'High',
      rank: 2,
      meaning: 'I cannot do an important part of my job.',
    });
  });

  it('keeps a meaning to 160 characters, and never empty', async () => {
    const long = await send('PATCH', '/api/support/setup/priorities/LOW', {
      meaning: 'x'.repeat(161),
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: 'InvalidSupportSetup', field: 'meaning' });

    const empty = await send('PATCH', '/api/support/setup/priorities/LOW', { meaning: ' ' });
    expect(empty.status).toBe(400);

    expect(
      (await send('PATCH', '/api/support/setup/priorities/LOW', { meaning: 'x'.repeat(160) }))
        .status,
    ).toBe(200);
  });

  it('has no priority of a code it does not know', async () => {
    const response = await send('PATCH', '/api/support/setup/priorities/URGENT', {
      meaning: 'Now.',
    });

    expect(response.status).toBe(404);
  });
});

/* ------------------------------------------------------------------------- settings */

describe('whether employees may suggest a priority', () => {
  it('is switched off and on by an admin, who is named on the row', async () => {
    const off = await send('PATCH', '/api/support/setup/settings', {
      employeesMaySuggestPriority: false,
    });

    expect(off.status).toBe(200);
    expect(((await off.json()) as Setup).employeesMaySuggestPriority).toBe(false);

    const { rows } = await admin.query(
      'SELECT employee_may_suggest_priority, updated_by FROM support_settings',
    );
    expect(rows).toEqual([{ employee_may_suggest_priority: false, updated_by: people.officer }]);
  });

  it('wants a yes or a no', async () => {
    const response = await send('PATCH', '/api/support/setup/settings', {
      employeesMaySuggestPriority: 'maybe',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ field: 'employeesMaySuggestPriority' });
  });
});

/* ------------------------------------------------------------------------ the audit */

describe('the audit log (SUP 72)', () => {
  it('records every change, and who made it', async () => {
    const before = await lastAuditId();

    await send('POST', '/api/support/setup/types', { name: 'Printing' });
    await send('PATCH', `/api/support/setup/types/${await typeId('Printing')}`, {
      name: 'Printers',
    });
    await send('POST', `/api/support/setup/types/${await typeId('Printers')}/retire`);
    await send('PATCH', '/api/support/setup/priorities/MEDIUM', { meaning: 'It slows me down.' });
    await send('PATCH', '/api/support/setup/settings', { employeesMaySuggestPriority: false });

    const entries = await auditSince(before);

    expect(entries.map((one) => [one.action, one.entity])).toEqual([
      ['CREATE', 'support_request_type'],
      ['UPDATE', 'support_request_type'],
      ['UPDATE', 'support_request_type'],
      ['UPDATE', 'support_priority'],
      ['UPDATE', 'support_settings'],
    ]);
    expect(entries.every((one) => one.actor_employee_id === people.officer)).toBe(true);
    expect(entries[3]).toMatchObject({
      entity_id: 'MEDIUM',
      after: { meaning: 'It slows me down.' },
    });
    expect(entries[4]).toMatchObject({
      entity_id: '1',
      before: { employee_may_suggest_priority: true },
      after: { employee_may_suggest_priority: false },
    });
  });

  it('writes nothing where nothing changed', async () => {
    await send('PATCH', '/api/support/setup/settings', { employeesMaySuggestPriority: false });
    const before = await lastAuditId();

    await send('PATCH', '/api/support/setup/settings', { employeesMaySuggestPriority: false });
    await send('POST', `/api/support/setup/types/${await typeId('Hardware')}/move`, {
      direction: 'up',
    });

    expect(await auditSince(before)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ everybody else */

describe('somebody who is not a support admin', () => {
  it.each([
    ['an employee', () => ({ employeeId: people.ceo })],
    ['an agent', () => ({ employeeId: people.commercialDirector })],
    ['a portal System Administrator', () => ({ employeeId: people.headOfHr, sysAdmin: true })],
  ])('as %s, is told who keeps the lists, with a 403, and changes nothing', async (_who, as) => {
    await admin.query(
      `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, 'AGENT', $2)`,
      [people.commercialDirector, people.headOfHr],
    );
    const other = await typeId('Other');
    denials.clear();

    const attempts = [
      ['GET', '/api/support/setup', undefined],
      ['POST', '/api/support/setup/types', { name: 'Printing' }],
      ['PATCH', `/api/support/setup/types/${other}`, { name: 'Anything else' }],
      ['POST', `/api/support/setup/types/${other}/move`, { direction: 'up' }],
      ['POST', `/api/support/setup/types/${other}/retire`, undefined],
      ['POST', `/api/support/setup/types/${other}/restore`, undefined],
      ['PATCH', '/api/support/setup/priorities/LOW', { meaning: 'Whenever.' }],
      ['PATCH', '/api/support/setup/settings', { employeesMaySuggestPriority: false }],
    ] as const;

    for (const [method, path, body] of attempts) {
      const response = await send(method, path, body, as());

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: 'NotAuthorised',
        message:
          'Request types, priorities and their settings are kept by a support admin. Ask one of ' +
          'them.',
      });
    }

    expect(denials.entries.map((one) => one.action)).toEqual(attempts.map(() => 'setUp'));
    expect(await offered()).toEqual(['Hardware', 'Software', 'Network / VPN', 'Access', 'Other']);

    const views = await send('GET', '/api/support/me', undefined, as());
    expect(await views.json()).toMatchObject({ setUp: false });
  });
});
