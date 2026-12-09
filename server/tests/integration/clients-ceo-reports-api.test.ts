import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { PINNED_DATE } from '../setup/pinned-date.js';
import { seed } from '../../seeds/seed.mjs';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import { ClientsRoleRepository } from '../../src/apps/clients/role.db.js';
import { type Asker, type ClientsApp, startClientsApp } from '../support/clients-app.js';
import { paragraphsOf } from '../support/docx.js';
import { recordingDenials } from '../support/recording-denials.js';

/**
 * CEO reports over HTTP, against a real database. #292, Clients SRS CLI 83.
 *
 * Today is {@link PINNED_DATE}, 30 October 2026, so a first report is offered 1 to 30 October.
 * The seed names Kwame (`people.ceo`) as the Chief Executive; he holds no clients role.
 */

const testDatabaseUrl = await databaseForThisFile();

const denials = recordingDenials();

let db: Kysely<Database>;
let admin: Client;
let app: ClientsApp;
let people: Record<string, string>;

let bdManager: Asker;
let otherBdManager: Asker;
let associate: Asker;
let colleague: Asker;
let ceo: Asker;
let nobody: Asker;

const TODAY = PINNED_DATE;
const MONTH_BEGAN = '2026-10-01';

interface Ceo {
  id: string;
  author: { id: string; name: string };
  period: { from: string; to: string };
  status: string;
  submittedAt: string | null;
  submittedTo: { id: string; name: string } | null;
  team: { author: { id: string }; activities: number; stepsOverdue: number }[];
  totals: { activities: number; stageMoves: number; stepsOverdue: number };
  pipeline: {
    recorded: { amountMinor: number; currency: string }[];
    opportunities: number;
    clients: number;
    stages: { stage: string; opportunities: number }[];
    pocsTotal: number;
  };
  sections: { key: string; heading: string; body: string | null }[];
  figuresAt: string;
  may: { change: boolean };
}

interface Listed {
  mine: { reports: Ceo[]; draftId: string | null; nextPeriod: { from: string; to: string } } | null;
  received: Ceo[] | null;
}

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();
  app = await startClientsApp(db, denials);
});

beforeEach(async () => {
  people = (await seed(admin)) as Record<string, string>;

  const grants = new ClientsRoleRepository(db);
  await grants.grant(people.commercialDirector, 'BD_MANAGER', people.headOfHr, 'them');
  await grants.grant(people.financeManager, 'BD_MANAGER', people.headOfHr, 'them');
  await grants.grant(people.officer, 'ASSOCIATE', people.headOfHr, 'them');
  await grants.grant(people.teamLead, 'ASSOCIATE', people.headOfHr, 'them');

  bdManager = { employeeId: people.commercialDirector };
  otherBdManager = { employeeId: people.financeManager };
  associate = { employeeId: people.officer };
  colleague = { employeeId: people.teamLead };
  ceo = { employeeId: people.ceo };
  nobody = { employeeId: people.engineer };

  await admin.query(`DELETE FROM email_outbox WHERE kind = 'CLIENTS_CEO_REPORT'`);
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

/* ------------------------------------------------------------------------------ helpers */

async function list(as: Asker): Promise<Listed> {
  const response = await app.send('GET', '/api/clients/ceo-reports', as);
  expect(response.status).toBe(200);

  return (await response.json()) as Listed;
}

async function draft(as: Asker = bdManager, period: object = {}): Promise<Ceo> {
  const response = await app.send('POST', '/api/clients/ceo-reports', as, period);
  expect(response.status).toBe(201);

  return (await response.json()) as Ceo;
}

function send(method: string, path: string, as: Asker = bdManager, body?: unknown) {
  return app.send(method, `/api/clients/ceo-reports${path}`, as, body);
}

async function read(id: string, as: Asker = bdManager): Promise<Ceo> {
  const response = await send('GET', `/${id}`, as);
  expect(response.status).toBe(200);

  return (await response.json()) as Ceo;
}

/** A client of somebody's, by name. */
async function aClient(name: string, owner: string = people.officer): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO clients_client (name, type_id, owner_id)
     SELECT $1, id, $2::bigint FROM clients_client_type WHERE name = 'Bank' RETURNING id`,
    [name, owner],
  );
  return rows[0].id;
}

/** `count` calls to a client logged by somebody on a day, each with what came of it. */
async function calls(
  client: string,
  by: string,
  on: string,
  count = 1,
  outcome = 'They want a demo',
) {
  for (let made = 0; made < count; made += 1) {
    await admin.query(
      `INSERT INTO clients_activity (client_id, kind, happened_on, logged_by, outcome)
       VALUES ($1, 'CALL', $2, $3, $4)`,
      [client, on, by, outcome],
    );
  }
}

/** A next step of somebody's for a client, due on a day, made early in October. */
async function aStep(client: string, owner: string, description: string, dueOn: string) {
  await admin.query(
    `INSERT INTO clients_next_step (client_id, description, due_on, owner_id, source, created_by,
                                    created_at)
     VALUES ($1, $2, $3, $4, 'MANUAL', $4, '2026-10-02T09:00:00Z')`,
    [client, description, dueOn, owner],
  );
}

/** An open deal with a value, for the pipeline. */
async function anOpenDeal(name: string, valueMinor: number | null) {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO clients_client (name, type_id, owner_id)
     SELECT $1, id, $2::bigint FROM clients_client_type WHERE name = 'Bank' RETURNING id`,
    [name, people.officer],
  );
  await admin.query(
    `INSERT INTO clients_opportunity (client_id, product_id, owner_id, value_minor, currency)
     SELECT $1, id, $2, $3::bigint, CASE WHEN $3::bigint IS NULL THEN NULL ELSE 'GHS' END
       FROM clients_product WHERE name = 'CreditStudio'`,
    [rows[0].id, people.officer, valueMinor],
  );
}

async function emails() {
  return (
    await admin.query<{
      recipient_employee_id: string;
      subject: string;
      text_body: string;
      dedupe_key: string;
    }>(
      `SELECT recipient_employee_id, subject, text_body, dedupe_key
         FROM email_outbox WHERE kind = 'CLIENTS_CEO_REPORT' ORDER BY id`,
    )
  ).rows;
}

/* -------------------------------------------------------------- task 1: drafting a report */

describe('a BD manager drafting a CEO report', () => {
  it('is offered the 1st of the month to today, for a first one', async () => {
    expect(await list(bdManager)).toEqual({
      mine: { reports: [], draftId: null, nextPeriod: { from: MONTH_BEGAN, to: TODAY } },
      received: null,
    });
  });

  it('is offered the day after the one they submitted last', async () => {
    const first = await draft(bdManager, { from: '2026-10-01', to: '2026-10-15' });
    expect((await send('POST', `/${first.id}/submit`)).status).toBe(200);

    expect((await list(bdManager)).mine?.nextPeriod).toEqual({ from: '2026-10-16', to: TODAY });
    /* Nobody else's is moved by it. */
    expect((await list(otherBdManager)).mine?.nextPeriod).toEqual({ from: MONTH_BEGAN, to: TODAY });
  });

  it('drafts one for the period offered, or asked for', async () => {
    const drafted = await draft();
    expect(drafted).toMatchObject({
      author: { id: people.commercialDirector },
      period: { from: MONTH_BEGAN, to: TODAY },
      status: 'DRAFT',
      may: { change: true },
    });
    expect((await list(bdManager)).mine?.draftId).toBe(drafted.id);

    expect((await draft(otherBdManager, { from: '2026-10-10', to: '2026-10-20' })).period).toEqual({
      from: '2026-10-10',
      to: '2026-10-20',
    });
  });

  it('refuses a period ending after today, or starting after it ends', async () => {
    const later = await send('POST', '', bdManager, { to: '2026-10-31' });
    expect(later.status).toBe(400);
    expect(await later.json()).toMatchObject({ error: 'InvalidCeoReport', field: 'to' });

    const backwards = await send('POST', '', bdManager, { from: '2026-10-20', to: '2026-10-19' });
    expect(backwards.status).toBe(400);
    expect(await backwards.json()).toMatchObject({ field: 'from' });
  });

  it('keeps each BD manager to one draft at a time', async () => {
    await draft();

    const second = await send('POST', '', bdManager, {});
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: 'CeoReportDraftOpen' });

    await draft(otherBdManager);
  });

  it('is a BD manager’s alone', async () => {
    expect((await send('POST', '', associate, {})).status).toBe(403);
    expect((await send('POST', '', nobody, {})).status).toBe(404);
    expect((await send('POST', '', ceo, {})).status).toBe(404);
  });
});

/* ------------------------------------------------------------- task 2: what it is built from */

describe('what a CEO report is built from', () => {
  /* The company's pipeline, not the associates' reports (the user, 9 December 2026). */
  it('takes everybody’s logged work in its period, with a row for each person', async () => {
    const ecobank = await aClient('Ecobank');
    await calls(ecobank, people.officer, '2026-10-05', 3);
    await calls(ecobank, people.teamLead, TODAY, 4);
    await calls(ecobank, people.commercialDirector, '2026-10-12');
    await aStep(ecobank, people.officer, 'Send the pricing', '2026-10-20');
    /* Before the period: not in it. */
    await calls(ecobank, people.officer, '2026-09-30', 9);

    const report = await draft();

    expect(report.totals).toMatchObject({ activities: 8, stepsOverdue: 1 });
    const rows = new Map(
      report.team.map((row) => [row.author.id, [row.activities, row.stepsOverdue]]),
    );
    expect(Object.fromEntries(rows)).toEqual({
      [people.officer]: [3, 1],
      [people.teamLead]: [4, 0],
      [people.commercialDirector]: [1, 0],
    });
  });

  it('takes the pipeline as it stands', async () => {
    await anOpenDeal('Ecobank', 1_000_000);
    await anOpenDeal('ADB', 250_000);
    await anOpenDeal('GCB', null);

    const report = await draft();

    expect(report.pipeline).toMatchObject({
      recorded: [{ amountMinor: 1_250_000, currency: 'GHS' }],
      opportunities: 3,
      clients: 3,
      pocsTotal: 0,
    });
    expect(report.pipeline.stages.find((one) => one.stage === 'DISCOVERY')?.opportunities).toBe(3);
  });

  /* As the weekly report to management has them: the user, 8 December 2026. */
  it('starts under the headings of the weekly report, saying so where nothing was logged', async () => {
    expect((await draft()).sections.map((one) => [one.key, one.heading, one.body])).toEqual([
      ['EXECUTIVE_SUMMARY', 'Executive Summary', 'No client activity was logged in this period.'],
      ['ACHIEVEMENTS', 'Key Achievements', null],
      ['OUTSTANDING', 'Outstanding Matters', null],
      ['PRIORITIES', 'Next Week Priorities', null],
      ['CONCLUSION', 'Conclusion', null],
    ]);
  });

  /* Every section, from the company's pipeline (the user, 9 December 2026). */
  it('is filled in from the company’s pipeline, and again but for what is reworded', async () => {
    const ecobank = await aClient('Ecobank');
    await calls(ecobank, people.officer, '2026-10-05');
    await aStep(ecobank, people.officer, 'Send the pricing', '2026-10-20');
    await aStep(ecobank, people.teamLead, 'Book the demo', '2026-11-03');

    const drafted = await draft();
    expect(drafted.sections.map((one) => [one.key, one.body])).toEqual([
      [
        'EXECUTIVE_SUMMARY',
        'In this period the team worked with Ecobank. ' +
          'Next steps with Ecobank remain outstanding.',
      ],
      [
        `CLIENT_${ecobank}`,
        'A call was held on 5 October. They want a demo. ' +
          'The step to send the pricing (due 20 October) remains outstanding. ' +
          'The next step is to book the demo by 3 November.',
      ],
      ['ACHIEVEMENTS', null],
      ['OUTSTANDING', 'Ecobank: send the pricing, due 20 October.'],
      ['PRIORITIES', 'Ecobank: book the demo, by 3 November.'],
      [
        'CONCLUSION',
        'In this period the team progressed work with Ecobank. Next the focus turns to the ' +
          'next steps with Ecobank, and to closing out what remains outstanding.',
      ],
    ]);

    await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { [`CLIENT_${ecobank}`]: 'Ecobank are keen.' },
    });
    const adb = await aClient('ADB', people.teamLead);
    await calls(adb, people.teamLead, '2026-10-06', 1, 'Pricing agreed.');

    const updated = (await (await send('POST', `/${drafted.id}/figures`)).json()) as Ceo;
    const body = (key: string) => updated.sections.find((section) => section.key === key)?.body;
    expect(body(`CLIENT_${ecobank}`)).toBe('Ecobank are keen.');
    expect(body(`CLIENT_${adb}`)).toBe('A call was held on 6 October. Pricing agreed.');
    expect(body('EXECUTIVE_SUMMARY')).toMatch(
      /^In this period the team worked with Ecobank and ADB\./,
    );
  });
});

/* --------------------------------------------------------------- task 3: saved figures */

describe('the figures saved with a CEO report', () => {
  it('are kept as they were, and saved afresh when its author asks', async () => {
    const ecobank = await aClient('Ecobank');
    await calls(ecobank, people.officer, '2026-10-05', 3);
    const drafted = await draft();

    await calls(ecobank, people.teamLead, '2026-10-06', 4);
    await anOpenDeal('ADB', 1_000_000);

    const later = await read(drafted.id);
    expect(later.totals.activities).toBe(3);
    expect(later.pipeline.opportunities).toBe(0);
    expect(later.figuresAt).toBe(drafted.figuresAt);

    const response = await send('POST', `/${drafted.id}/figures`);
    expect(response.status).toBe(200);
    const updated = (await response.json()) as Ceo;
    expect(updated.totals.activities).toBe(7);
    expect(updated.pipeline.opportunities).toBe(1);
  });
});

/* ------------------------------------------------------- task 4: editable until submitted */

describe('changing a CEO report', () => {
  it('takes a new period, saving its figures for it', async () => {
    await calls(await aClient('Ecobank'), people.officer, '2026-10-05', 3);
    const drafted = await draft(bdManager, { from: '2026-10-10' });
    expect(drafted.totals.activities).toBe(0);

    const response = await send('PATCH', `/${drafted.id}`, bdManager, { from: '2026-10-01' });
    expect(response.status).toBe(200);
    expect(((await response.json()) as Ceo).totals.activities).toBe(3);
  });

  it('takes the BD manager’s words, those left out kept', async () => {
    const drafted = await draft();

    await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { EXECUTIVE_SUMMARY: 'Fidelity signed.', OUTSTANDING: 'ADB pricing.' },
    });
    const response = await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { OUTSTANDING: null },
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as Ceo).sections.map((one) => one.body)).toEqual([
      'Fidelity signed.',
      null,
      null,
      null,
      null,
    ]);

    const unknown = await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { PROGRESS: 'x' },
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({
      error: 'InvalidCeoReport',
      field: 'sections.PROGRESS',
    });
  });

  it('is discarded and kept, which frees its author to start another', async () => {
    const drafted = await draft();

    const response = await send('POST', `/${drafted.id}/discard`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'DISCARDED', may: { change: false } });
    expect(await list(bdManager)).toMatchObject({ mine: { reports: [], draftId: null } });
    await draft();
  });

  it('is its author’s alone', async () => {
    const drafted = await draft();

    for (const somebody of [otherBdManager, associate, ceo]) {
      expect((await send('PATCH', `/${drafted.id}`, somebody, { from: '2026-10-02' })).status).toBe(
        404,
      );
      expect((await send('POST', `/${drafted.id}/submit`, somebody)).status).toBe(404);
    }
  });

  it('is fixed once submitted, for everybody', async () => {
    const drafted = await draft();
    expect((await send('POST', `/${drafted.id}/submit`)).status).toBe(200);

    for (const response of [
      await send('PATCH', `/${drafted.id}`, bdManager, { from: '2026-10-02' }),
      await send('PATCH', `/${drafted.id}/sections`, bdManager, { sections: { CONCLUSION: 'x' } }),
      await send('POST', `/${drafted.id}/figures`),
      await send('POST', `/${drafted.id}/discard`),
      await send('POST', `/${drafted.id}/submit`),
    ]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'CeoReportSubmitted' });
    }

    /* The Chief Executive may read it, not change it. */
    expect((await send('POST', `/${drafted.id}/figures`, ceo)).status).toBe(403);
  });
});

/* ------------------------------------------------------- task 5: submitting to the CEO */

describe('submitting a CEO report', () => {
  it('saves its figures a last time, fixes it, and emails the Chief Executive once', async () => {
    const drafted = await draft();
    await calls(await aClient('Ecobank'), people.officer, '2026-10-05', 3);

    const response = await send('POST', `/${drafted.id}/submit`);
    expect(response.status).toBe(200);
    const submitted = (await response.json()) as Ceo;
    expect(submitted).toMatchObject({
      status: 'SUBMITTED',
      submittedTo: { id: people.ceo },
      may: { change: false },
    });
    expect(submitted.totals.activities).toBe(3);
    /* The words as its author last saw them: nothing is filled in as it goes. */
    expect(submitted.sections).toEqual(drafted.sections);

    const sent = await emails();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      recipient_employee_id: people.ceo,
      dedupe_key: `CLIENTS_CEO_REPORT:${drafted.id}`,
    });
    expect(sent[0].subject).toMatch(/^Report to the CEO from /);
    expect(sent[0].text_body).toContain(`http://portal.test/#/clients/ceo-report/${drafted.id}`);
  });

  it('is refused with nobody named as the Chief Executive, and stays a draft', async () => {
    /* The database keeps somebody named; a database nobody has set up yet has nobody. */
    await admin.query('ALTER TABLE organisation_setting DISABLE TRIGGER USER');
    await admin.query('UPDATE organisation_setting SET ceo_employee_id = NULL');
    await admin.query('ALTER TABLE organisation_setting ENABLE TRIGGER USER');
    const drafted = await draft();

    const response = await send('POST', `/${drafted.id}/submit`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'NoChiefExecutive' });
    expect((await read(drafted.id)).status).toBe('DRAFT');
    expect(await emails()).toEqual([]);
  });

  /* #292: nothing is ever sent without the BD manager choosing to. */
  it('is the only thing that sends anything', async () => {
    const drafted = await draft();
    await send('PATCH', `/${drafted.id}`, bdManager, { from: '2026-10-02' });
    await send('PATCH', `/${drafted.id}/sections`, bdManager, { sections: { CONCLUSION: 'x' } });
    await send('POST', `/${drafted.id}/figures`);
    await send('GET', `/${drafted.id}/pdf`);
    await send('GET', `/${drafted.id}/docx`);
    await send('POST', `/${drafted.id}/discard`);
    await draft();

    expect(await emails()).toEqual([]);
  });
});

/* ------------------------------------------------- the Chief Executive, and who sees what */

describe('the Chief Executive', () => {
  it('sees the tile and the CEO reports, and nothing else in clients', async () => {
    const apps = await app.send('GET', '/api/me/apps', ceo);
    expect(await apps.json()).toEqual({ apps: expect.arrayContaining(['clients']) as string[] });

    const me = await app.send('GET', '/api/clients/me', ceo);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      readCeoReports: true,
      draftCeoReports: false,
      pocs: false,
      setUp: false,
    });

    for (const path of [
      '/api/clients/pipeline',
      '/api/clients/dashboard',
      '/api/clients/meeting-reports',
    ]) {
      expect((await app.send('GET', path, ceo)).status).toBe(404);
    }
    expect(await list(ceo)).toEqual({ mine: null, received: [] });
  });

  /* #292, done when: the CEO receives it. */
  it('receives every submitted report, and no draft', async () => {
    const theirs = await draft();
    await send('POST', `/${theirs.id}/submit`);
    const others = await draft(otherBdManager);
    await send('POST', `/${others.id}/submit`, otherBdManager);
    const stillDrafting = await draft();

    expect((await list(ceo)).received?.map((one) => one.id).sort()).toEqual(
      [theirs.id, others.id].sort(),
    );
    expect((await read(theirs.id, ceo)).status).toBe('SUBMITTED');
    expect((await read(theirs.id, ceo)).may.change).toBe(false);

    const draftByLink = await send('GET', `/${stillDrafting.id}`, ceo);
    expect(draftByLink.status).toBe(404);
  });

  it('stops being shown them when somebody else is named', async () => {
    const drafted = await draft();
    await send('POST', `/${drafted.id}/submit`);
    await admin.query('UPDATE organisation_setting SET ceo_employee_id = $1', [people.opsDirector]);

    expect((await send('GET', `/${drafted.id}`, ceo)).status).toBe(404);
    expect((await read(drafted.id, { employeeId: people.opsDirector })).status).toBe('SUBMITTED');
  });
});

describe('who can see a CEO report', () => {
  it('is its author’s, and the Chief Executive’s once submitted, by list and by link', async () => {
    const drafted = await draft();
    const missing = await (await send('GET', '/987654321', otherBdManager)).json();

    for (const somebody of [otherBdManager, associate, colleague]) {
      const byLink = await send('GET', `/${drafted.id}`, somebody);
      expect(byLink.status).toBe(404);
      expect(await byLink.json()).toEqual(missing);
    }
    expect((await list(otherBdManager)).mine?.reports).toEqual([]);
    expect((await send('GET', `/${drafted.id}`, nobody)).status).toBe(404);

    denials.clear();
    await send('GET', `/${drafted.id}`, otherBdManager);
    expect(denials.last()).toMatchObject({ action: 'readCeoReport', subject: drafted.id });
  });

  it('downloads as a PDF for whoever may read it', async () => {
    const drafted = await draft();

    const pdf = await send('GET', `/${drafted.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toMatch(/^application\/pdf/);
    expect(pdf.headers.get('content-disposition')).toMatch(
      /^attachment; filename="report-to-the-ceo-[a-z0-9-]+-2026-10-01-to-2026-10-30\.pdf"$/,
    );
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString('latin1'),
    ).toBe('%PDF-');

    for (const format of ['pdf', 'docx']) {
      expect((await send('GET', `/${drafted.id}/${format}`, ceo)).status).toBe(404);
    }
    await send('POST', `/${drafted.id}/submit`);
    for (const format of ['pdf', 'docx']) {
      expect((await send('GET', `/${drafted.id}/${format}`, ceo)).status).toBe(200);
      expect((await send('GET', `/${drafted.id}/${format}`, otherBdManager)).status).toBe(404);
    }
  });

  /* The user, 8 December 2026: either, whichever is picked. */
  it('downloads as a Word document too', async () => {
    const drafted = await draft();
    await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { PRIORITIES: 'Close ADB\nCall GCB' },
    });

    const docx = await send('GET', `/${drafted.id}/docx`);
    expect(docx.status).toBe(200);
    expect(docx.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(docx.headers.get('content-disposition')).toMatch(
      /^attachment; filename="report-to-the-ceo-[a-z0-9-]+-2026-10-01-to-2026-10-30\.docx"$/,
    );
    expect(paragraphsOf(Buffer.from(await docx.arrayBuffer())).slice(-4)).toEqual([
      '2. Next Week Priorities',
      'The team will focus on:',
      'Close ADB',
      'Call GCB',
    ]);
  });
});

/* #292, done when: the BD manager can produce and submit it, from the company's pipeline. */
describe('from the company’s pipeline to the CEO', () => {
  it('goes from what the team logged to a submitted report the CEO reads', async () => {
    const ecobank = await aClient('Ecobank');
    await calls(ecobank, people.officer, '2026-10-05', 1, 'Ecobank qualified.');

    const drafted = await draft();
    await send('PATCH', `/${drafted.id}/sections`, bdManager, {
      sections: { EXECUTIVE_SUMMARY: 'Ecobank is moving.' },
    });
    expect((await send('POST', `/${drafted.id}/submit`)).status).toBe(200);

    const received = await read(drafted.id, ceo);
    expect(received.sections.map((one) => one.body).slice(0, 2)).toEqual([
      'Ecobank is moving.',
      'A call was held on 5 October. Ecobank qualified.',
    ]);
  });
});
