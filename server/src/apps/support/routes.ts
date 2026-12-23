/**
 * Support, over HTTP. #317, Support TDD 11.
 *
 * Every route is under `/support`, and every one asks `supportPolicy` through its service; none
 * decides anything itself. There is no door, as clients has: everybody uses support (SUP 62).
 *
 * Still being built, so app.ts mounts this outside production only: `/api/support` answers 404
 * there until it goes live, and the portal home shows no support card there either.
 */

import express, { type NextFunction, type Request, type Response, Router } from 'express';
import { actorOf } from '../../core/http/identify.js';
import { accessOf, viewsOf } from './access.js';
import { MAX_FILE_BYTES, MAX_FILES, type SentFile, SupportFileTooLarge } from './attachment.js';
import type { Grant } from './role.js';
import type { SupportRoleRepository } from './role.db.js';
import type { RoleService, RolesScreen } from './role.service.js';
import { InvalidSupportRequest } from './request.js';
import type { QueueService } from './queue.service.js';
import type { RequestService } from './request.service.js';
import type { RoutingService } from './routing.service.js';
import type { StatusService } from './status.service.js';
import type { SetupService } from './setup.service.js';

export interface SupportRoutes {
  /** Who holds what, read for `/support/me`. */
  grants: Pick<SupportRoleRepository, 'rolesOf'>;
  /** The roles screen. A portal System Administrator's. */
  roles: RoleService;
  /** #318. Request types, priorities and their settings. An admin's. */
  setup?: SetupService;
  /** #319. Raising a request. Everybody's. */
  requests?: RequestService;
  /** #325. The incoming queue. An admin's. */
  queues?: QueueService;
  /** #326. Routing a request to an agent. An admin's. */
  routing?: RoutingService;
  /** #328. Moving a request on, and its history. Its agent's, and an admin's. */
  statuses?: StatusService;
}

export function supportRoutes({
  grants,
  roles,
  setup,
  requests,
  queues,
  routing,
  statuses,
}: SupportRoutes): Router {
  const routes = Router();

  /** Which parts of support this person has, so the screen draws only those. */
  routes.get('/support/me', (_request: Request, response: Response, next: NextFunction) => {
    const actor = actorOf(response);

    void accessOf(actor, grants)
      .then((access) => {
        response.json(viewsOf(actor, access));
      })
      .catch(next);
  });

  /** Who holds which role, and who could be granted one. */
  routes.get('/support/roles', (_request: Request, response: Response, next: NextFunction) => {
    void roles
      .screen(actorOf(response))
      .then((screen) => {
        response.json(screenAsJson(screen));
      })
      .catch(next);
  });

  /** Grants a role: `{ employeeId, role }`. */
  routes.post('/support/roles', (request: Request, response: Response, next: NextFunction) => {
    void roles
      .grant(actorOf(response), request.body)
      .then((grant) => {
        response.status(201).json(grantAsJson(grant));
      })
      .catch(next);
  });

  /** Ends a grant. The row stays, as the record that it was held and who ended it. */
  routes.delete(
    '/support/roles/:id',
    (request: Request, response: Response, next: NextFunction) => {
      void roles
        .end(actorOf(response), String(request.params.id))
        .then((grant) => {
          response.json(grantAsJson(grant));
        })
        .catch(next);
    },
  );

  if (setup !== undefined) {
    setupRoutes(routes, setup);
  }

  if (requests !== undefined) {
    requestRoutes(routes, requests);
    fileRoutes(routes, requests);
  }

  if (queues !== undefined) {
    /** Every request nobody has routed yet, with its counts (SUP 08 to SUP 10). #325. */
    routes.get(
      '/support/queue/incoming',
      answer((_request, response) => queues.incoming(actorOf(response))),
    );

    /** Every request, newest first, searched and filtered by the query string (TDD 11). #329. */
    routes.get(
      '/support/requests',
      answer((request, response) =>
        queues.allRequests(actorOf(response), request.query as Record<string, unknown>),
      ),
    );

    /** The requests assigned to the asker, an agent, not yet Closed (TDD 7). #327. */
    routes.get(
      '/support/queue/mine',
      answer(async (_request, response) => ({ requests: await queues.mine(actorOf(response)) })),
    );
  }

  if (statuses !== undefined) {
    /** Moves it: `{ toStatus, message?, version }` (SRS section 5). Answers with it as it now stands. */
    routes.post(
      '/support/requests/:number/status',
      answer((request, response) =>
        statuses.move(actorOf(response), paramOf(request, 'number'), request.body),
      ),
    );

    /** Every move it has made, who made each and when (SUP 21). #328. */
    routes.get(
      '/support/requests/:number/history',
      answer(async (request, response) => ({
        changes: await statuses.history(actorOf(response), paramOf(request, 'number')),
      })),
    );
  }

  if (routing !== undefined) {
    /** Who a request could be routed to, how busy each is, and the priorities to confirm (SUP 12). */
    routes.get(
      '/support/requests/:number/route',
      answer((request, response) => routing.choices(actorOf(response), paramOf(request, 'number'))),
    );

    /** Routes it: `{ agentId, priority, note?, version }` (SUP 11, SUP 13). #326. */
    routes.post(
      '/support/requests/:number/route',
      answer((request, response) =>
        routing.route(actorOf(response), paramOf(request, 'number'), request.body),
      ),
    );
  }

  return routes;
}

/** Raising a request, under `/support/requests` (TDD 11). #319. */
function requestRoutes(routes: Router, requests: RequestService): void {
  /** What the New request form is built from. */
  routes.get(
    '/support/requests/new',
    answer((_request, response) => requests.form(actorOf(response))),
  );

  /**
   * Raises a request: `{ requestTypeId, title, description, priority? }` (SUP 06), as JSON or, with
   * its files, as a multipart form (#324).
   */
  routes.post(
    '/support/requests',
    multipart,
    answer(async (request, response) => {
      const { fields, files } = await formIn(request);

      return requests.raise(actorOf(response), fields, files);
    }, 201),
  );

  /** My requests: the asker's own, newest first, with who they are (SUP 64). #321. */
  routes.get(
    '/support/requests/mine',
    answer((_request, response) => requests.mine(actorOf(response))),
  );

  /**
   * One request by its number, with its conversation. #320, #322. After `/support/requests/new`
   * and `/support/requests/mine`, so that neither is ever read as a number.
   */
  routes.get(
    '/support/requests/:number',
    answer((request, response) => requests.open(actorOf(response), paramOf(request, 'number'))),
  );

  /**
   * Replies on a request, or adds an internal note to it: `{ body, visibility? }`, PUBLIC unless it
   * says INTERNAL, as JSON or, with its files, as a multipart form. Answers with the request as it
   * now stands. #322, #323, #324.
   */
  routes.post(
    '/support/requests/:number/messages',
    multipart,
    answer(async (request, response) => {
      const { fields, files } = await formIn(request);

      return requests.addMessage(actorOf(response), paramOf(request, 'number'), fields, files);
    }, 201),
  );

  /** Marks the conversation read up to a message: `{ messageId }` (SUP 42). #322. */
  routes.post(
    '/support/requests/:number/read',
    answer(
      (request, response) =>
        requests.markRead(actorOf(response), paramOf(request, 'number'), request.body),
      204,
    ),
  );
}

/**
 * Files on requests, under `/support/attachments` (TDD 10, 11). #324. Each asks whether this person
 * may have the file before anything is sent, and the browser keeps no copy on the way.
 */
function fileRoutes(routes: Router, requests: RequestService): void {
  /**
   * The file, saved under its own name: a 302 to a signed address straight to it, good for five
   * minutes, or its bytes where storage mints none, sent so that nothing in them can run here.
   */
  routes.get(
    '/support/attachments/:id',
    (request: Request, response: Response, next: NextFunction) => {
      void requests
        .download(actorOf(response), paramOf(request, 'id'))
        .then((found) => {
          response.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');

          if ('url' in found) {
            response.status(302).location(found.url).end();
            return;
          }

          response
            .status(200)
            .set('Content-Type', 'application/octet-stream')
            .set('X-Content-Type-Options', 'nosniff')
            .set('Content-Disposition', dispositionFor(found.file.name, 'attachment'))
            .send(found.content);
        })
        .catch(next);
    },
  );

  /**
   * A PDF or a picture, shown in the browser (the user, 21 December 2026); anything else is sent to
   * its download. The bytes come from here, since storage's own link only ever saves a file, and
   * only as one of the kinds that a browser never runs as a page, by what they were found to be.
   */
  routes.get(
    '/support/attachments/:id/open',
    (request: Request, response: Response, next: NextFunction) => {
      const id = paramOf(request, 'id');

      void requests
        .view(actorOf(response), id)
        .then((found) => {
          response.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');

          if (found === null) {
            response.status(302).location(`/api/support/attachments/${id}`).end();
            return;
          }

          response
            .status(200)
            .set('Content-Type', found.file.contentType)
            .set('X-Content-Type-Options', 'nosniff')
            .set('Content-Disposition', dispositionFor(found.file.name, 'inline'))
            .send(found.content);
        })
        .catch(next);
    },
  );
}

/**
 * Reads the body of a multipart form, up to what {@link MAX_FILES} files and the words beside them
 * come to. Anything else, such as JSON, passes by. One over it is refused by the parser before any
 * route sees it, and is answered here with support's own limit rather than leave's.
 */
function multipart(request: Request, response: Response, next: NextFunction): void {
  const limit = MAX_FILES * MAX_FILE_BYTES + 1024 * 1024;

  express.raw({ type: 'multipart/form-data', limit })(request, response, (error) => {
    next(
      (error as { type?: unknown } | undefined)?.type === 'entity.too.large'
        ? new SupportFileTooLarge()
        : error,
    );
  });
}

/** What a form sent: its fields by name, and its files. JSON is all fields. */
async function formIn(request: Request): Promise<{ fields: unknown; files: SentFile[] }> {
  const body: unknown = request.body;

  if (!Buffer.isBuffer(body)) {
    return { fields: body, files: [] };
  }

  /* Node reads multipart itself, as the body of a web Response. */
  const form = await new globalThis.Response(new Uint8Array(body), {
    headers: { 'content-type': request.get('content-type') ?? '' },
  })
    .formData()
    .catch(() => {
      throw new InvalidSupportRequest('files', 'That did not arrive in one piece. Send it again.');
    });

  const fields: Record<string, string> = {};
  const files: SentFile[] = [];

  for (const [name, value] of form.entries()) {
    if (typeof value === 'string') {
      /* A form sends every line break as CRLF; kept, and counted, as the one that was typed. */
      fields[name] = value.replace(/\r\n/g, '\n');
    } else {
      files.push({ name: value.name, content: Buffer.from(await value.arrayBuffer()) });
    }
  }

  return { fields, files };
}

/** `Content-Disposition` with the name in both forms: an ASCII one, and what it is called. */
function dispositionFor(name: string, how: 'attachment' | 'inline'): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');

  return `${how}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Request types, priorities and whether employees may suggest one, under `/support/setup` (TDD
 * 11). #318. Each changing route answers with the whole tab, so the screen redraws from what the
 * server now holds.
 */
function setupRoutes(routes: Router, setup: SetupService): void {
  routes.get(
    '/support/setup',
    answer((_request, response) => setup.setup(actorOf(response))),
  );

  routes.post(
    '/support/setup/types',
    answer((request, response) => setup.addType(actorOf(response), request.body), 201),
  );

  routes.patch(
    '/support/setup/types/:id',
    answer((request, response) =>
      setup.renameType(actorOf(response), paramOf(request, 'id'), request.body),
    ),
  );

  routes.post(
    '/support/setup/types/:id/move',
    answer((request, response) =>
      setup.moveType(actorOf(response), paramOf(request, 'id'), request.body),
    ),
  );

  routes.post(
    '/support/setup/types/:id/retire',
    answer((request, response) => setup.retireType(actorOf(response), paramOf(request, 'id'))),
  );

  routes.post(
    '/support/setup/types/:id/restore',
    answer((request, response) => setup.restoreType(actorOf(response), paramOf(request, 'id'))),
  );

  routes.patch(
    '/support/setup/priorities/:code',
    answer((request, response) =>
      setup.rewordPriority(actorOf(response), paramOf(request, 'code'), request.body),
    ),
  );

  routes.patch(
    '/support/setup/settings',
    answer((request, response) => setup.changeSettings(actorOf(response), request.body)),
  );
}

/** Answers with the result, as JSON. */
function answer(work: (request: Request, response: Response) => Promise<unknown>, status = 200) {
  return (request: Request, response: Response, next: NextFunction) => {
    void work(request, response)
      .then((result) => {
        response.status(status).json(result);
      })
      .catch(next);
  };
}

function paramOf(request: Request, name: string): string {
  return String(request.params[name]);
}

function screenAsJson(screen: RolesScreen): unknown {
  return {
    today: screen.today,
    grants: screen.grants.map((grant) => ({
      ...grant,
      grantedAt: grant.grantedAt.toISOString(),
    })),
    people: screen.people,
  };
}

function grantAsJson(grant: Grant): unknown {
  return {
    id: grant.id,
    employeeId: grant.employeeId,
    role: grant.role,
    grantedBy: grant.grantedBy,
    grantedAt: grant.grantedAt.toISOString(),
    endedAt: grant.endedAt?.toISOString() ?? null,
    endedBy: grant.endedBy,
    endedReason: grant.endedReason,
  };
}
