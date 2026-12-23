import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Kysely } from 'kysely';
import { signedInAs } from '../../src/core/auth/actor.js';
import { Guard } from '../../src/core/auth/policy.js';
import type { Database } from '../../src/core/db/index.js';
import { answerProblems, NO_SUCH_ROUTE } from '../../src/core/http/problems.js';
import type { Storage } from '../../src/core/storage/index.js';
import { EmployeeRepository } from '../../src/core/organisation/employee/employee.db.js';
import { portalRoutes } from '../../src/core/portal/routes.js';
import { SupportRoleRepository } from '../../src/apps/support/role.db.js';
import { RoleService } from '../../src/apps/support/role.service.js';
import { supportRoutes } from '../../src/apps/support/routes.js';
import { SupportFiles } from '../../src/apps/support/attachment.files.js';
import type { Scanner } from '../../src/core/scanning/index.js';
import { SignatureScanner } from '../../src/core/scanning/signature-scanner.js';
import {
  SupportAllRequestsRepository,
  SupportQueueRepository,
} from '../../src/apps/support/queue.db.js';
import { QueueService } from '../../src/apps/support/queue.service.js';
import { SupportRoutingRepository } from '../../src/apps/support/routing.db.js';
import { RoutingService } from '../../src/apps/support/routing.service.js';
import { SupportStatusRepository } from '../../src/apps/support/status.db.js';
import { StatusService } from '../../src/apps/support/status.service.js';
import { SupportRequestRepository } from '../../src/apps/support/request.db.js';
import { RequestService } from '../../src/apps/support/request.service.js';
import { SupportSetupRepository } from '../../src/apps/support/setup.db.js';
import { SetupService } from '../../src/apps/support/setup.service.js';
import { supportVisibility } from '../../src/apps/support/visibility.js';
import { InMemoryStorage } from './in-memory-storage.js';
import type { RecordingDenialLog } from './recording-denials.js';

/**
 * Support over HTTP, for an integration test: its routes, the portal home's `/api/me/apps`, and
 * the catch-all for an address with nothing at it, all as app.ts mounts them. #317, #318, #319.
 *
 * In front, a stand in for `identify` that builds the actor exactly as signing in does: the test
 * names who is asking in `x-test-employee`, and `x-test-sysadmin: yes` makes them a portal
 * System Administrator, as ./clients-app.ts does.
 */
export interface SupportApp {
  /** `body` is sent as JSON, or, where it is a FormData or a Blob, as it is. */
  send(method: string, path: string, as: Asker, body?: unknown): Promise<globalThis.Response>;
  close(): Promise<void>;
}

/** Who is asking, and whether they are a portal System Administrator. */
export interface Asker {
  employeeId: string;
  sysAdmin?: boolean;
}

export async function startSupportApp(
  db: Kysely<Database>,
  denials: RecordingDenialLog,
  /** #324. Where files go, and what scans them. */
  storage: Storage = new InMemoryStorage(),
  scanner: Scanner = new SignatureScanner(),
): Promise<SupportApp> {
  const app = express();
  app.use(express.json());

  app.use((request: Request, response: Response, next: NextFunction) => {
    const employeeId = request.header('x-test-employee');

    if (employeeId !== undefined) {
      response.locals.actor = signedInAs(employeeId, {
        roles:
          request.header('x-test-sysadmin') === 'yes' ? ['EMPLOYEE', 'SYS_ADMIN'] : ['EMPLOYEE'],
        isManager: false,
      });
    }
    next();
  });

  const guard = new Guard(denials);
  const grants = new SupportRoleRepository(db);
  const lists = new SupportSetupRepository(db);
  const requests = new SupportRequestRepository(db);
  const employees = new EmployeeRepository(db);
  const requestService = new RequestService(
    guard,
    grants,
    requests,
    lists,
    new SupportFiles(storage, scanner),
  );

  app.use(
    '/api',
    supportRoutes({
      grants,
      roles: new RoleService(guard, grants, employees),
      setup: new SetupService(guard, grants, lists),
      requests: requestService,
      queues: new QueueService(
        guard,
        grants,
        new SupportQueueRepository(db),
        new SupportAllRequestsRepository(db),
      ),
      routing: new RoutingService(
        guard,
        grants,
        requests,
        new SupportRoutingRepository(db),
        lists,
        employees,
      ),
      statuses: new StatusService(
        guard,
        grants,
        requests,
        new SupportStatusRepository(db),
        requestService,
      ),
    }),
  );
  app.use('/api', portalRoutes({ apps: [supportVisibility(guard)] }));
  app.use('/api', (_request: Request, response: Response) => {
    response.status(404).json(NO_SUCH_ROUTE);
  });
  app.use(answerProblems());

  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => {
      resolve(listening);
    });
  });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  return {
    send(method, path, as, body) {
      const headers: Record<string, string> = { 'x-test-employee': as.employeeId };

      if (as.sysAdmin === true) headers['x-test-sysadmin'] = 'yes';
      const asItIs = body === undefined || body instanceof FormData || body instanceof Blob;
      if (!asItIs) {
        headers['content-type'] = 'application/json';
      }

      return fetch(`${origin}${path}`, {
        method,
        headers,
        body: asItIs ? body : JSON.stringify(body),
        /* A test looks at where a download points, rather than going there. */
        redirect: 'manual',
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
