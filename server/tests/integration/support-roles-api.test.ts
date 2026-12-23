import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { type Asker, type SupportApp, startSupportApp } from '../support/support-app.js';
import { recordingDenials } from '../support/recording-denials.js';

/**
 * The support roles screen, and the tile, over HTTP against a real database. #317, Support SRS
 * SUP 62, SUP 63, TDD 12.
 *
 * Mounted as app.ts mounts it, by ../support/support-app.ts.
 */

const testDatabaseUrl = await databaseForThisFile();

const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();

  app = await startSupportApp(db, denials);
});

beforeEach(async () => {
  /* The seed empties employee with CASCADE, which empties support_role with it. */
  people = (await seed(admin)) as Record<string, string>;
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

function send(method: string, path: string, as: Asker, body?: unknown) {
  return app.send(method, path, as, body);
}

/** The system administrator in these tests: the head of HR, who holds no support role. */
function sysadmin(): Asker {
  return { employeeId: people.headOfHr, sysAdmin: true };
}

async function grant(employeeId: string, role: string): Promise<string> {
  const response = await send('POST', '/api/support/roles', sysadmin(), { employeeId, role });
  expect(response.status).toBe(201);

  return ((await response.json()) as { id: string }).id;
}

async function liveRows(): Promise<{ employee_id: string; role: string }[]> {
  return (
    await admin.query<{ employee_id: string; role: string }>(
      'SELECT employee_id, role FROM support_role WHERE ended_at IS NULL ORDER BY id',
    )
  ).rows;
}

/* ------------------------------------------------------------------------ the tile */

describe('the Support tile', () => {
  it('is on every employee’s portal home, whatever roles they hold (SUP 62)', async () => {
    for (const asker of [{ employeeId: people.officer }, { employeeId: people.ceo }, sysadmin()]) {
      const response = await send('GET', '/api/me/apps', asker);

      expect(await response.json()).toEqual({ apps: ['support'] });
    }
  });
});

/* -------------------------------------------------------- what each person is shown */

describe('what support shows somebody', () => {
  it('is nothing extra for an employee with no role', async () => {
    const response = await send('GET', '/api/support/me', { employeeId: people.officer });

    expect(await response.json()).toEqual({
      manageRoles: false,
      incoming: false,
      setUp: false,
      myQueue: false,
      allRequests: false,
    });
  });

  it('is the roles screen for a portal System Administrator', async () => {
    const response = await send('GET', '/api/support/me', sysadmin());

    expect(await response.json()).toEqual({
      manageRoles: true,
      incoming: false,
      setUp: false,
      myQueue: false,
      allRequests: false,
    });
  });

  it('is the incoming queue for an admin, on the next load after the grant', async () => {
    const before = await send('GET', '/api/support/me', { employeeId: people.officer });
    expect(await before.json()).toMatchObject({ incoming: false });

    await grant(people.officer, 'ADMIN');

    const after = await send('GET', '/api/support/me', { employeeId: people.officer });
    expect(await after.json()).toEqual({
      manageRoles: false,
      incoming: true,
      setUp: true,
      myQueue: false,
      allRequests: true,
    });
  });

  it('is their own queue, and not the incoming queue, for an agent (#327)', async () => {
    await grant(people.officer, 'AGENT');

    const response = await send('GET', '/api/support/me', { employeeId: people.officer });
    expect(await response.json()).toMatchObject({ incoming: false, myQueue: true });
  });
});

/* --------------------------------------------------------- a system administrator */

describe('a portal System Administrator', () => {
  it('sees who holds what, admins first, and everybody at the company to choose from', async () => {
    await grant(people.officer, 'AGENT');
    await grant(people.commercialDirector, 'ADMIN');

    const response = await send('GET', '/api/support/roles', sysadmin());
    expect(response.status).toBe(200);

    const screen = (await response.json()) as {
      grants: {
        role: string;
        holder: { id: string; current: boolean };
        grantedBy: { id: string };
      }[];
      people: { id: string }[];
    };

    expect(screen.grants.map((one) => [one.role, one.holder.id])).toEqual([
      ['ADMIN', people.commercialDirector],
      ['AGENT', people.officer],
    ]);
    expect(screen.grants.every((one) => one.holder.current)).toBe(true);
    expect(screen.grants.every((one) => one.grantedBy.id === people.headOfHr)).toBe(true);

    const ids = screen.people.map((one) => one.id);
    expect(ids).toContain(people.officer);
    expect(ids).not.toContain(people.leaver);
  });

  it('grants agent or admin to any employee, recording who granted it and when', async () => {
    const response = await send('POST', '/api/support/roles', sysadmin(), {
      employeeId: people.officer,
      role: 'AGENT',
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      employeeId: people.officer,
      role: 'AGENT',
      grantedBy: people.headOfHr,
      endedAt: null,
    });

    const { rows } = await admin.query<{ granted_by: string; granted_at: Date }>(
      'SELECT granted_by, granted_at FROM support_role WHERE employee_id = $1',
      [people.officer],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].granted_by).toBe(people.headOfHr);
    expect(rows[0].granted_at).toBeInstanceOf(Date);
  });

  it('may grant both roles to one person, but each only once at a time', async () => {
    await grant(people.officer, 'AGENT');
    await grant(people.officer, 'ADMIN');

    const again = await send('POST', '/api/support/roles', sysadmin(), {
      employeeId: people.officer,
      role: 'AGENT',
    });

    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'SupportRoleAlreadyHeld' });
  });

  it('cannot grant a role to somebody who has left', async () => {
    const response = await send('POST', '/api/support/roles', sysadmin(), {
      employeeId: people.leaver,
      role: 'AGENT',
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'SupportGranteeNotCurrent' });
    expect(await liveRows()).toEqual([]);
  });

  it('is told what to fix in a request that makes no sense', async () => {
    const noRole = await send('POST', '/api/support/roles', sysadmin(), {
      employeeId: people.officer,
      role: 'OWNER',
    });
    expect(noRole.status).toBe(400);
    expect(await noRole.json()).toMatchObject({ error: 'InvalidSupportGrant', field: 'role' });

    const nobody = await send('POST', '/api/support/roles', sysadmin(), { role: 'AGENT' });
    expect(nobody.status).toBe(400);
    expect(await nobody.json()).toMatchObject({
      error: 'InvalidSupportGrant',
      field: 'employeeId',
    });

    const noSuchPerson = await send('POST', '/api/support/roles', sysadmin(), {
      employeeId: '987654321',
      role: 'AGENT',
    });
    expect(noSuchPerson.status).toBe(404);
  });

  it('ends a role, which stays on the record with who ended it, when and why', async () => {
    const id = await grant(people.officer, 'ADMIN');

    const response = await send('DELETE', `/api/support/roles/${id}`, sysadmin());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      endedBy: people.headOfHr,
      endedReason: 'REVOKED',
    });

    const { rows } = await admin.query<{
      employee_id: string;
      granted_by: string;
      ended_by: string;
      ended_reason: string;
      ended_at: Date;
    }>('SELECT employee_id, granted_by, ended_by, ended_reason, ended_at FROM support_role');
    expect(rows).toEqual([
      {
        employee_id: people.officer,
        granted_by: people.headOfHr,
        ended_by: people.headOfHr,
        ended_reason: 'REVOKED',
        ended_at: expect.any(Date) as Date,
      },
    ]);

    /* And they no longer have the incoming queue. */
    const views = await send('GET', '/api/support/me', { employeeId: people.officer });
    expect(await views.json()).toMatchObject({ incoming: false });
  });

  it('cannot end a role twice, or one that is not there', async () => {
    const id = await grant(people.officer, 'AGENT');
    await send('DELETE', `/api/support/roles/${id}`, sysadmin());

    const twice = await send('DELETE', `/api/support/roles/${id}`, sysadmin());
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ error: 'SupportGrantAlreadyEnded' });

    const nothing = await send('DELETE', '/api/support/roles/987654321', sysadmin());
    expect(nothing.status).toBe(404);
  });

  it('may grant the role again once it has ended', async () => {
    const id = await grant(people.officer, 'AGENT');
    await send('DELETE', `/api/support/roles/${id}`, sysadmin());

    await grant(people.officer, 'AGENT');

    expect(await liveRows()).toEqual([{ employee_id: people.officer, role: 'AGENT' }]);
  });
});

/* ------------------------------------------------------------------ everybody else */

describe('somebody who is not a portal System Administrator', () => {
  it.each([
    ['an employee', () => ({ employeeId: people.officer })],
    ['a support admin', () => ({ employeeId: people.commercialDirector })],
  ])('as %s, is told who grants roles, with a 403, and the attempt is logged', async (_who, as) => {
    await grant(people.commercialDirector, 'ADMIN');
    const id = await grant(people.opsDirector, 'AGENT');
    denials.clear();

    for (const [method, path, body] of [
      ['GET', '/api/support/roles', undefined],
      ['POST', '/api/support/roles', { employeeId: people.officer, role: 'ADMIN' }],
      ['DELETE', `/api/support/roles/${id}`, undefined],
    ] as const) {
      const response = await send(method, path, as(), body);

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: 'NotAuthorised',
        message:
          'Roles in support are granted and ended by a portal system administrator. Ask one of ' +
          'them.',
      });
    }

    expect(denials.entries.map((one) => one.action)).toEqual([
      'manageRoles',
      'manageRoles',
      'manageRoles',
    ]);
    expect(await liveRows()).toEqual([
      { employee_id: people.commercialDirector, role: 'ADMIN' },
      { employee_id: people.opsDirector, role: 'AGENT' },
    ]);
  });
});
