/**
 * Every authorisation question support asks. #317, Support TDD 12, SRS SUP 67.
 *
 * The one place support's access rules are written. Every route asks one of these through its
 * service, and the tile on the portal home asks {@link supportPolicy.seeTile}, the same module;
 * the queries will take their WHERE clauses from here too (TDD 7, 12.1).
 *
 * Support knows a System Administrator by `actor.isSysAdmin` and never by the portal's role
 * codes, which are Rota's vocabulary (.dependency-cruiser.cjs, `support-not-to-roles`). Its own
 * two roles are passed in by the caller, read from support_role, so every answer here is pure.
 *
 * Unlike clients, support is everybody's: every employee raises requests (SUP 62), so there is
 * no door, and a refusal of something support plainly has, such as the roles screen, says who
 * can do it rather than pretending it is not there.
 */

import type { Actor } from '../../core/auth/actor.js';
import { type Decision, policyFor } from '../../core/auth/policy.js';
import type { SupportRole } from './role.js';

const about = policyFor('support');

/** What support knows about who is asking, beyond the actor itself. */
export interface SupportAccess {
  /** The support roles the actor holds today. Empty for most staff. */
  holds: readonly SupportRole[];
}

export const supportPolicy = {
  /**
   * The Support tile on the portal home: everybody's (SUP 62, TDD 12.2). The roles change what
   * somebody sees inside, not whether they get in.
   */
  seeTile(actor: Actor): Decision {
    return about.allow(actor, 'seeTile');
  },

  /**
   * Raising a request, and the form for it: everybody's (SUP 62, TDD 12.1). A request is somebody's
   * own (TDD principle 1), so the system, which is nobody, raises none.
   */
  raiseRequest(actor: Actor): Decision {
    return actor.employeeId !== null
      ? about.allow(actor, 'raiseRequest')
      : about.refuse(actor, 'raiseRequest', null, 'not a person');
  },

  /**
   * My requests: the actor's own, and nobody else's (SUP 64). Everybody's, as a person, since
   * everybody raises requests (SUP 62). #321.
   */
  seeOwnRequests(actor: Actor): Decision {
    return actor.employeeId !== null
      ? about.allow(actor, 'seeOwnRequests')
      : about.refuse(actor, 'seeOwnRequests', null, 'not a person');
  },

  /**
   * Reading one request by its number. So far its requester's alone, for the confirmation once it
   * is raised (#320); the agent it is assigned to and an admin join when their screens are built
   * (SUP 64, TDD 12.1).
   *
   * `requesterId` is null where no request has that number. Refused without a word either way, so
   * that a number that is somebody else's answers exactly as one that is nobody's: not found, never
   * not allowed, and nobody learns that a colleague asked for help (SUP 65).
   */
  seeRequest(actor: Actor, number: string, requesterId: string | null): Decision {
    if (requesterId === null) {
      return about.refuse(actor, 'seeRequest', number, 'no such request');
    }

    return actor.employeeId === requesterId
      ? about.allow(actor, 'seeRequest', number)
      : about.refuse(actor, 'seeRequest', number, 'not their request');
  },

  /**
   * Granting and ending the two roles (SUP 63). A portal System Administrator's, the holder
   * decided in SRS open item 1, following clients (TDD 17 item 1); a person, not the system,
   * so that every grant names who made it.
   *
   * Refused openly: the screen is no secret where everybody uses support (#317).
   */
  manageRoles(actor: Actor, grantId: string | null = null): Decision {
    return isAPersonWhoAdministers(actor)
      ? about.allow(actor, 'manageRoles', grantId)
      : about.refuseOpenly(
          actor,
          'manageRoles',
          grantId,
          'not a portal System Administrator',
          'Roles in support are granted and ended by a portal system administrator. Ask one ' +
            'of them.',
        );
  },

  /**
   * The incoming queue: every New request, to route (SUP 08 to SUP 12). An admin's. Only the
   * screen asks it so far, to know whether to draw it; the queue's own routes will ask it too.
   */
  workIncoming(actor: Actor, access: SupportAccess): Decision {
    return access.holds.includes('ADMIN')
      ? about.allow(actor, 'workIncoming')
      : about.refuse(actor, 'workIncoming', null, 'not a support admin');
  },

  /**
   * The Settings tab: request types, what each priority means, and whether employees may suggest
   * one (SUP 50 to SUP 52). An admin's (TDD 12.1, setup).
   *
   * Refused openly, as TDD 11.1 has it for an admin action by somebody else (ADMIN_ONLY): the
   * lists are on every request form, so that somebody keeps them is no secret.
   */
  setUp(actor: Actor, access: SupportAccess, subject: string | null = null): Decision {
    return access.holds.includes('ADMIN')
      ? about.allow(actor, 'setUp', subject)
      : about.refuseOpenly(
          actor,
          'setUp',
          subject,
          'not a support admin',
          'Request types, priorities and their settings are kept by a support admin. Ask one of ' +
            'them.',
        );
  },
};

/** Whether a message is for everybody on the request or for agents and admins only (SUP 38). */
export type MessageVisibility = 'PUBLIC' | 'INTERNAL';

/**
 * Which messages a reader is shown, for the query's WHERE clause: somebody reading as the
 * requester sees public ones only, never an internal note (SUP 39, SUP 68, TDD principle 5).
 * Built here, so no query decides it for itself.
 */
export function messagesShownTo(reading: 'REQUESTER'): readonly MessageVisibility[] {
  void reading;

  return ['PUBLIC'];
}

/** A portal System Administrator with an employee record: a person, not the system. */
function isAPersonWhoAdministers(actor: Actor): boolean {
  return actor.isSysAdmin && actor.employeeId !== null;
}
