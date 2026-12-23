/**
 * What support knows about who is asking: the support roles they hold today. #317.
 *
 * Read fresh on each request from support_role, so a role granted a moment ago is there on the
 * next page load rather than at the next sign in. The answer is handed to `supportPolicy`,
 * which decides; this only reads.
 */

import type { Actor } from '../../core/auth/actor.js';
import { type SupportAccess, supportPolicy } from './policy.js';
import type { SupportRoleRepository } from './role.db.js';

/**
 * Which parts of support this person has, so the screen draws only those. Each is the policy's
 * own answer to the question that part's routes ask; the routes still refuse whatever the
 * screen draws.
 */
export interface SupportViews {
  /** Who holds which role. A portal System Administrator's. */
  manageRoles: boolean;
  /** The incoming queue. An admin's. */
  incoming: boolean;
  /** The Settings tab: request types, priorities and their settings. An admin's. #318. */
  setUp: boolean;
  /** The requests assigned to them. An agent's. #327. */
  myQueue: boolean;
  /** Every request, searched and filtered. An admin's. #329. */
  allRequests: boolean;
}

export function viewsOf(actor: Actor, access: SupportAccess): SupportViews {
  return {
    manageRoles: supportPolicy.manageRoles(actor).allowed,
    incoming: supportPolicy.workIncoming(actor, access).allowed,
    setUp: supportPolicy.setUp(actor, access).allowed,
    myQueue: supportPolicy.workOwnQueue(actor, access).allowed,
    allRequests: supportPolicy.seeAllRequests(actor, access).allowed,
  };
}

export async function accessOf(
  actor: Actor,
  grants: Pick<SupportRoleRepository, 'rolesOf'>,
): Promise<SupportAccess> {
  /* The system is nobody, and nobody holds a support role. */
  if (actor.employeeId === null) {
    return { holds: [] };
  }

  return { holds: await grants.rolesOf(actor.employeeId) };
}
