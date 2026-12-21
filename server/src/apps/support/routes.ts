/**
 * Support, over HTTP. #317, Support TDD 11.
 *
 * Every route is under `/support`, and every one asks `supportPolicy` through its service; none
 * decides anything itself. There is no door, as clients has: everybody uses support (SUP 62).
 *
 * Still being built, so app.ts mounts this outside production only: `/api/support` answers 404
 * there until it goes live, and the portal home shows no support card there either.
 */

import { type NextFunction, type Request, type Response, Router } from 'express';
import { actorOf } from '../../core/http/identify.js';
import { accessOf, viewsOf } from './access.js';
import type { Grant } from './role.js';
import type { SupportRoleRepository } from './role.db.js';
import type { RoleService, RolesScreen } from './role.service.js';
import type { RequestService } from './request.service.js';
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
}

export function supportRoutes({ grants, roles, setup, requests }: SupportRoutes): Router {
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

  /** Raises a request: `{ requestTypeId, title, description, priority? }` (SUP 06). */
  routes.post(
    '/support/requests',
    answer((request, response) => requests.raise(actorOf(response), request.body), 201),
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
   * says INTERNAL. Answers with the request as it now stands. #322, #323.
   */
  routes.post(
    '/support/requests/:number/messages',
    answer(
      (request, response) =>
        requests.addMessage(actorOf(response), paramOf(request, 'number'), request.body),
      201,
    ),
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
