import { createHash } from 'node:crypto';
import type { Kysely } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseForThisFile } from '../setup/test-database.js';
import { seed } from '../../seeds/seed.mjs';
import { MAX_FILE_BYTES } from '../../src/apps/support/attachment.js';
import { type Database, databaseFor } from '../../src/core/db/index.js';
import type { Scanner } from '../../src/core/scanning/index.js';
import { SignatureScanner } from '../../src/core/scanning/signature-scanner.js';
import { UnavailableScanner } from '../../src/core/scanning/unavailable-scanner.js';
import { InMemoryStorage } from '../support/in-memory-storage.js';
import { recordingDenials } from '../support/recording-denials.js';
import { A_DOCX, A_PDF, A_PNG, A_PROGRAM, AN_INFECTED_PDF } from '../support/sample-files.js';
import { type SupportApp, startSupportApp } from '../support/support-app.js';

/**
 * Files on requests, over HTTP against a real database. #324, Support SRS SUP 40, SUP 41, SUP 69,
 * TDD 10, TDD 15.
 */

const testDatabaseUrl = await databaseForThisFile();

/** Mints a link where `link` is set, as Supabase does, and fails to keep what `fails` says. */
class SwitchableStorage extends InMemoryStorage {
  link: string | undefined;
  fails: ((content: Buffer) => boolean) | undefined;

  override put(content: Buffer, folder?: string) {
    return this.fails?.(content) === true
      ? Promise.reject(new Error('the bucket cannot be reached'))
      : super.put(content, folder);
  }

  override async linkTo(key: string) {
    await super.linkTo(key);
    return this.link;
  }
}

const denials = recordingDenials();
const storage = new SwitchableStorage();
let scanner: Scanner = new SignatureScanner();

let db: Kysely<Database>;
let admin: Client;
let app: SupportApp;
let people: Record<string, string>;
let typeId: string;

interface Attached {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
}

interface Page {
  number: string;
  description: string;
  files: Attached[];
  messages: { body: string; internal: boolean; files: Attached[] }[];
}

beforeAll(async () => {
  db = databaseFor(testDatabaseUrl);
  admin = new Client({ connectionString: testDatabaseUrl });
  await admin.connect();

  app = await startSupportApp(db, denials, storage, { scan: (content) => scanner.scan(content) });
});

beforeEach(async () => {
  people = (await seed(admin)) as Record<string, string>;
  await admin.query('TRUNCATE support_request_type RESTART IDENTITY CASCADE');
  typeId = (
    await admin.query(
      `INSERT INTO support_request_type (name, sort) VALUES ('Other', 1) RETURNING id`,
    )
  ).rows[0].id;
  await admin.query('TRUNCATE support_ticket_counter');
  await admin.query(
    `INSERT INTO support_role (employee_id, role, granted_by)
     VALUES ($1, 'AGENT', $2), ($2, 'ADMIN', $2)`,
    [people.teamLead, people.ceo],
  );

  storage.reset();
  storage.link = undefined;
  storage.fails = undefined;
  scanner = new SignatureScanner();
  denials.clear();
});

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await admin?.end();
});

/* --------------------------------------------------------------------- helpers */

type Sent = [name: string, content: Buffer];

const PDF: Sent = ['form.pdf', A_PDF];
const PNG: Sent = ['screen.png', A_PNG];
const LOG: Sent = ['vpn.log', Buffer.from('09:14 dropped\r\n')];
const YEAR = new Date().getUTCFullYear();
const FIRST = `SUP-${String(YEAR)}-000001`;

function formOf(fields: Record<string, string>, files: Sent[]): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const [name, content] of files)
    form.append('files', new File([new Uint8Array(content)], name));

  return form;
}

function raise(files: Sent[], fields: Record<string, string> = {}) {
  return app.send(
    'POST',
    '/api/support/requests',
    { employeeId: people.officer },
    formOf({ requestTypeId: typeId, title: 'VPN', description: 'It drops.', ...fields }, files),
  );
}

/** Writes on a request: a reply, unless told it is a note. */
function write(
  number: string,
  body: string,
  files: Sent[],
  as = people.officer,
  visibility = 'PUBLIC',
) {
  return app.send(
    'POST',
    `/api/support/requests/${number}/messages`,
    { employeeId: as },
    formOf({ body, visibility }, files),
  );
}

async function page(number = FIRST, as = people.officer): Promise<Page> {
  const response = await app.send('GET', `/api/support/requests/${number}`, { employeeId: as });
  expect(response.status).toBe(200);

  return (await response.json()) as Page;
}

const download = (id: string, as = people.officer, sysAdmin = false) =>
  app.send('GET', `/api/support/attachments/${id}`, { employeeId: as, sysAdmin });

const open = (id: string, as = people.officer, sysAdmin = false) =>
  app.send('GET', `/api/support/attachments/${id}/open`, { employeeId: as, sysAdmin });

/** Gives the request to the team lead, who is an agent. */
async function assign(number = FIRST) {
  await admin.query(
    `UPDATE support_ticket
        SET status = 'ASSIGNED', assigned_agent_id = $1, priority_confirmed = true
      WHERE number = $2`,
    [people.teamLead, number],
  );
}

async function kept() {
  const count = async (table: string) =>
    (await admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

  return {
    requests: await count('support_ticket'),
    messages: await count('support_message'),
    files: await count('support_attachment'),
    bytes: storage.size,
  };
}

/* --------------------------------------------------------------------- sending */

describe('files sent with a new request', () => {
  it('are kept under its number, each with its checksum, and shown on it', async () => {
    const response = await raise([PDF, LOG], { description: 'It drops.\nEvery five minutes.' });

    expect(response.status).toBe(201);
    expect(((await response.json()) as { number: string }).number).toBe(FIRST);

    const { rows } = await admin.query('SELECT * FROM support_attachment ORDER BY id');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      message_id: null,
      original_filename: 'form.pdf',
      content_type: 'application/pdf',
      checksum_sha256: createHash('sha256').update(A_PDF).digest('hex'),
      uploaded_by: people.officer,
    });
    expect(Number(rows[0].size_bytes)).toBe(A_PDF.byteLength);
    expect(rows.map((one) => one.storage_key as string).sort()).toEqual(storage.keys().sort());
    for (const key of storage.keys()) {
      expect(key).toMatch(new RegExp(`^support/${FIRST}/[0-9a-f-]{36}$`));
    }

    const seen = await page();
    expect(seen.files).toEqual([
      { id: rows[0].id, name: 'form.pdf', contentType: 'application/pdf', sizeBytes: A_PDF.length },
      { id: rows[1].id, name: 'vpn.log', contentType: 'text/plain', sizeBytes: LOG[1].length },
    ]);
    /* A form sends a line break as two characters; it is kept as the one that was typed. */
    expect(seen.description).toBe('It drops.\nEvery five minutes.');
  });

  it('are not needed: a form with none raises it', async () => {
    expect((await raise([])).status).toBe(201);
    expect((await page()).files).toEqual([]);
  });

  it('leave no request behind where one of them cannot be kept', async () => {
    storage.fails = (content) => content.equals(A_PNG);

    expect((await raise([PDF, PNG])).status).toBe(500);
    expect(await kept()).toEqual({ requests: 0, messages: 0, files: 0, bytes: 0 });

    /* Nor a gap where its number was. */
    storage.fails = undefined;
    expect(((await (await raise([PDF])).json()) as { number: string }).number).toBe(FIRST);
  });

  it('are not kept where the request itself will not do', async () => {
    expect((await raise([PDF], { title: '' })).status).toBe(400);
    expect(await kept()).toEqual({ requests: 0, messages: 0, files: 0, bytes: 0 });
  });
});

describe('files sent on a message', () => {
  it('are shown on it, and not on the request', async () => {
    await raise([]);

    const response = await write(FIRST, 'Here it is.', [PNG, PDF]);

    expect(response.status).toBe(201);
    const now = (await response.json()) as Page;
    expect(now.files).toEqual([]);
    expect(now.messages.map((one) => [one.body, one.files.map((file) => file.name)])).toEqual([
      ['Here it is.', ['screen.png', 'form.pdf']],
    ]);
    expect(storage.keys().every((key) => key.startsWith(`support/${FIRST}/`))).toBe(true);
  });

  it('need no words with them (SUP 40)', async () => {
    await raise([]);

    expect((await write(FIRST, '  ', [PNG])).status).toBe(201);

    expect((await page()).messages).toMatchObject([{ body: '', files: [{ name: 'screen.png' }] }]);
    expect((await admin.query('SELECT body FROM support_message')).rows).toEqual([{ body: null }]);
  });

  it('count a line break in the words as one character, as the box does', async () => {
    await raise([]);
    const longest = 'x\n'.repeat(2499) + 'xx';

    expect((await write(FIRST, longest, [])).status).toBe(201);
    expect((await page()).messages[0].body).toBe(longest);
  });

  it('are not kept on a request that is Closed, or is not theirs', async () => {
    await raise([]);
    expect((await write(FIRST, 'Hello.', [PDF], people.teamLead)).status).toBe(404);

    await admin.query(
      `UPDATE support_ticket
          SET status = 'RESOLVED', resolution = 'Done.', resolved_by = $1, resolved_as = 'ADMIN',
              resolved_at = now()`,
      [people.ceo],
    );
    await admin.query(
      `UPDATE support_ticket SET status = 'CLOSED', closed_at = now(), closed_by_kind = 'ADMIN'`,
    );

    expect((await write(FIRST, 'One more.', [PDF])).status).toBe(409);
    expect(await kept()).toEqual({ requests: 1, messages: 0, files: 0, bytes: 0 });
  });
});

/* -------------------------------------------------------------------- refusals */

describe('files that will not do', () => {
  const CASES: [string, Sent[], number, string, string][] = [
    [
      'a renamed program',
      [PDF, ['screen.png', A_PROGRAM]],
      400,
      'SupportFileNotAccepted',
      '“screen.png” is not a kind of file',
    ],
    [
      'a script',
      [['fix.bat', Buffer.from('del *.*')]],
      400,
      'SupportFileNotAccepted',
      '“fix.bat” is not a kind of file',
    ],
    [
      'one over 10 MB',
      [['big.pdf', Buffer.concat([A_PDF, Buffer.alloc(MAX_FILE_BYTES)])]],
      413,
      'SupportFileTooLarge',
      '“big.pdf” is over 10 MB',
    ],
    [
      'more in all than five could be',
      [['big.pdf', Buffer.alloc(MAX_FILE_BYTES * 5 + 2 * 1024 * 1024)]],
      413,
      'SupportFileTooLarge',
      'Those files are too large. Each can be up to 10 MB.',
    ],
    [
      'six of them',
      [PDF, PDF, PDF, PDF, PDF, PDF],
      400,
      'InvalidSupportRequest',
      'Attach up to 5 files at once.',
    ],
    [
      'an empty one',
      [['a.pdf', Buffer.alloc(0)]],
      400,
      'InvalidSupportRequest',
      '“a.pdf” is empty.',
    ],
    [
      'an infected one',
      [PDF, ['bad.pdf', AN_INFECTED_PDF]],
      409,
      'SupportFileInfected',
      'The virus scanner refused “bad.pdf”',
    ],
  ];

  it.each(CASES)('%s: nothing is sent, and it says which and why', async (...one) => {
    const [, files, status, error, said] = one;
    await raise([]);

    for (const response of [await raise(files), await write(FIRST, 'Here.', files)]) {
      expect(response.status).toBe(status);
      const answer = (await response.json()) as { message: string };
      expect(answer).toMatchObject({ error, field: 'files' });
      expect(answer.message).toContain(said);
    }
    expect(await kept()).toEqual({ requests: 1, messages: 0, files: 0, bytes: 0 });
  });

  it('nothing is sent while files cannot be scanned (the user, 21 December 2026)', async () => {
    await raise([]);
    scanner = new UnavailableScanner();

    for (const response of [await raise([PDF]), await write(FIRST, 'Here.', [PDF])]) {
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: 'SupportFileNotScanned',
        field: 'files',
      });
    }
    expect(await kept()).toEqual({ requests: 1, messages: 0, files: 0, bytes: 0 });

    /* And words alone still go. */
    expect((await write(FIRST, 'Without it, then.', [])).status).toBe(201);
  });

  it('a form cut short is refused, not half read', async () => {
    await raise([]);
    const whole = new Response(formOf({ body: 'Here.' }, [PDF]));
    const type = whole.headers.get('content-type') ?? '';
    const bytes = new Uint8Array(await whole.arrayBuffer());

    const response = await app.send(
      'POST',
      `/api/support/requests/${FIRST}/messages`,
      { employeeId: people.officer },
      new Blob([bytes.subarray(0, bytes.length - 60)], { type }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ field: 'files' });
    expect(await kept()).toEqual({ requests: 1, messages: 0, files: 0, bytes: 0 });
  });
});

/* ------------------------------------------------------------------ having one */

describe('having a file', () => {
  it('is for the requester, its agent and an admin, and saves it under its name', async () => {
    await raise([['Café "log".pdf', A_PDF]]);
    await assign();
    const [{ id }] = (await page()).files;

    for (const who of [people.officer, people.teamLead, people.ceo]) {
      const response = await download(id, who);

      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(A_PDF);
      expect(response.headers.get('content-type')).toBe('application/octet-stream');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="Caf_ _log_.pdf"; filename*=UTF-8''Caf%C3%A9%20%22log%22.pdf`,
      );
    }
    expect(denials.entries).toEqual([]);
  });

  it('goes by a signed link where storage makes one', async () => {
    await raise([PDF]);
    const [{ id }] = (await page()).files;
    storage.link = 'https://storage.example/signed?token=y';

    const response = await download(id);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(storage.link);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('is nobody else’s, even with the link, as if there were none (SUP 69)', async () => {
    await raise([PDF]);
    const [{ id }] = (await page()).files;
    storage.link = 'https://storage.example/signed?token=y';

    /* An agent it is not assigned to, a portal System Administrator, and a file that is not there. */
    const answers = [
      await download(id, people.teamLead),
      await open(id, people.teamLead),
      await download(id, people.hrOfficer, true),
      await open(id, people.hrOfficer, true),
      await download('999999'),
      await download('../1'),
      await download('x'),
    ];

    const none = (await answers[4].clone().json()) as unknown;
    for (const one of answers) {
      expect(one.status).toBe(404);
      expect(one.headers.get('location')).toBeNull();
    }
    expect(await answers[0].json()).toEqual(none);
    expect(await answers[2].json()).toEqual(none);
  });

  it('ends with the agent’s role', async () => {
    await raise([PDF]);
    await assign();
    const [{ id }] = (await page()).files;
    expect((await download(id, people.teamLead)).status).toBe(200);

    await admin.query(
      `UPDATE support_role SET ended_at = now(), ended_by = $1, ended_reason = 'REVOKED'
        WHERE role = 'AGENT'`,
      [people.ceo],
    );

    expect((await download(id, people.teamLead)).status).toBe(404);
  });

  it('on an internal note is never the requester’s, admin or not (SUP 39, TDD 15)', async () => {
    await raise([]);
    await assign();
    const written = await write(
      FIRST,
      'Look.',
      [['secret.pdf', A_PDF]],
      people.teamLead,
      'INTERNAL',
    );
    const [{ id }] = ((await written.json()) as Page).messages[0].files;

    expect((await download(id, people.teamLead)).status).toBe(200);
    expect((await page(FIRST, people.ceo)).messages[0].files.map((one) => one.id)).toEqual([id]);

    for (const role of [null, 'ADMIN']) {
      if (role !== null) {
        await admin.query(
          `INSERT INTO support_role (employee_id, role, granted_by) VALUES ($1, $2, $3)`,
          [people.officer, role, people.ceo],
        );
      }
      expect((await download(id)).status).toBe(404);
      expect((await open(id)).status).toBe(404);
      expect(JSON.stringify(await page())).not.toContain('secret.pdf');
    }
  });
});

describe('opening a file in the browser (the user, 21 December 2026)', () => {
  it('shows a PDF or a picture as what its bytes are, whatever its name', async () => {
    await raise([PDF, ['page.html', A_PNG]]);
    const [pdf, png] = (await page()).files;
    /* Shown from here even where storage has a link, which only ever saves. */
    storage.link = 'https://storage.example/signed?token=y';

    for (const [file, type, content] of [
      [pdf, 'application/pdf', A_PDF],
      [png, 'image/png', A_PNG],
    ] as const) {
      const response = await open(file.id);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(type);
      expect(response.headers.get('content-disposition')).toMatch(/^inline;/);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
    }
  });

  it('sends anything else to its download', async () => {
    await raise([LOG, ['form.docx', A_DOCX]]);

    for (const { id } of (await page()).files) {
      const response = await open(id);

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`/api/support/attachments/${id}`);
    }
  });
});
