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

export interface SupportRoutes {
  /** Who holds what, read for `/support/me`. */
  grants: Pick<SupportRoleRepository, 'rolesOf'>;
  /** The roles screen. A portal System Administrator's. */
  roles: RoleService;
}

export function supportRoutes({ grants, roles }: SupportRoutes): Router {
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

  return routes;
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
