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

/** Whose a request is and who has it: what decides who may open it. */
export interface RequestParties {
  requesterId: string;
  /** The agent it is assigned to, or null while it is nobody's. */
  agentId: string | null;
}

/** What somebody is to a request they may open. #322. */
export type ReadingAs = 'REQUESTER' | 'AGENT' | 'ADMIN';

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
   * Opening one request by its number, with its conversation: its requester, the agent it is
   * assigned to, and any admin (SUP 64, TDD 12.1). #320, #322.
   *
   * `parties` is null where no request has that number. Refused without a word either way, so
   * that a number that is somebody else's answers exactly as one that is nobody's: not found, never
   * not allowed, and nobody learns that a colleague asked for help (SUP 65).
   */
  seeRequest(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    return forItsParties(actor, access, 'seeRequest', number, parties);
  },

  /**
   * Writing on a request's conversation: whoever may open it (TDD 12.1), and refused as quietly.
   * That a Closed one takes no more is where the request stands, not who is asking, so it is the
   * service's to say. #322.
   */
  replyTo(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    return forItsParties(actor, access, 'replyTo', number, parties);
  },

  /**
   * Writing an internal note on a request: its agent and any admin, never its requester, whatever
   * roles they hold (SUP 38, TDD 12.1). Refused without a word to them too: that there are notes
   * is not theirs to learn. #323.
   */
  addNote(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    return parties !== null && readingAs(actor, access, parties) === 'REQUESTER'
      ? about.refuse(actor, 'addNote', number, 'the requester')
      : forItsParties(actor, access, 'addNote', number, parties);
  },

  /**
   * Moving a request on from its workspace (SRS section 5, TDD 12.1): its agent and any admin, never
   * its requester, whatever roles they hold, and refused as quietly as opening it. #328.
   */
  moveRequest(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    return forItsStaff(actor, access, 'moveRequest', number, parties);
  },

  /** Its history, every move and who made it (SUP 21): for whoever may move it. #328. */
  seeHistory(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    return forItsStaff(actor, access, 'seeHistory', number, parties);
  },

  /**
   * Having a file: whoever is shown what it is on (SUP 69). One on an internal note is no more its
   * requester's than the note is (SUP 39, TDD 15). `file` is null where there is none, and either
   * way nothing is said, so a link passed on tells whoever it was passed to nothing. #324.
   */
  openFile(
    actor: Actor,
    access: SupportAccess,
    id: string,
    file: (RequestParties & { visibility: MessageVisibility }) | null,
  ): Decision {
    if (file === null) {
      return about.refuse(actor, 'openFile', id, 'no such file');
    }

    const reading = readingAs(actor, access, file);
    if (reading === null) {
      return about.refuse(actor, 'openFile', id, 'not their request');
    }

    return messagesShownTo(reading).includes(file.visibility)
      ? about.allow(actor, 'openFile', id)
      : about.refuse(actor, 'openFile', id, 'on an internal note');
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
   * The incoming queue: every New request, to route (SUP 08 to SUP 12). An admin's. #325.
   */
  workIncoming(actor: Actor, access: SupportAccess): Decision {
    return access.holds.includes('ADMIN')
      ? about.allow(actor, 'workIncoming')
      : about.refuse(actor, 'workIncoming', null, 'not a support admin');
  },

  /**
   * All requests: every request in every status, searched and filtered, for oversight (SRS 13.2).
   * An admin's, as a person, and refused without a word, as the incoming queue is. #329.
   */
  seeAllRequests(actor: Actor, access: SupportAccess): Decision {
    return actor.employeeId !== null && access.holds.includes('ADMIN')
      ? about.allow(actor, 'seeAllRequests')
      : about.refuse(actor, 'seeAllRequests', null, 'not a support admin');
  },

  /**
   * My queue: the requests assigned to this agent, and nobody else's (SUP 64, TDD 12.1). An agent's,
   * as a person. #327. Refused without a word, as the incoming queue is.
   */
  workOwnQueue(actor: Actor, access: SupportAccess): Decision {
    return actor.employeeId !== null && access.holds.includes('AGENT')
      ? about.allow(actor, 'workOwnQueue')
      : about.refuse(actor, 'workOwnQueue', null, 'not a support agent');
  },

  /**
   * Routing a request to an agent, and the list of them to choose from (SUP 11, SUP 12): an admin's,
   * their own request included, since somebody has to route it. #326.
   *
   * Refused without a word, as the queue is, so a number tells nobody whether it is a request
   * (SUP 65). That it is no longer New is where it stands, so it is the service's to say.
   */
  route(
    actor: Actor,
    access: SupportAccess,
    number: string,
    parties: RequestParties | null,
  ): Decision {
    if (parties === null) {
      return about.refuse(actor, 'route', number, 'no such request');
    }

    return actor.employeeId !== null && access.holds.includes('ADMIN')
      ? about.allow(actor, 'route', number)
      : about.refuse(actor, 'route', number, 'not a support admin');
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
 * What somebody is to a request, or null where it is not theirs to open. Its requester is always
 * that first, whatever roles they hold: an admin who asks for help reads their own request as
 * anybody else would, so no internal note about it ever reaches them (SUP 39). An agent has it
 * only while they hold the role. #322.
 */
export function readingAs(
  actor: Actor,
  access: SupportAccess,
  { requesterId, agentId }: RequestParties,
): ReadingAs | null {
  if (actor.employeeId === null) {
    return null;
  }
  if (actor.employeeId === requesterId) {
    return 'REQUESTER';
  }
  if (actor.employeeId === agentId && access.holds.includes('AGENT')) {
    return 'AGENT';
  }

  return access.holds.includes('ADMIN') ? 'ADMIN' : null;
}

/**
 * Which messages a reader is shown, for the query's WHERE clause: somebody reading as the
 * requester sees public ones only, never an internal note (SUP 39, SUP 68, TDD principle 5); its
 * agent and an admin see both (#323). Built here, so no query decides it for itself.
 */
export function messagesShownTo(reading: ReadingAs): readonly MessageVisibility[] {
  return reading === 'REQUESTER' ? ['PUBLIC'] : ['PUBLIC', 'INTERNAL'];
}

/** Allowed to whoever has a part in the request, and refused without a word to anybody else. */
function forItsParties(
  actor: Actor,
  access: SupportAccess,
  action: string,
  number: string,
  parties: RequestParties | null,
): Decision {
  if (parties === null) {
    return about.refuse(actor, action, number, 'no such request');
  }

  return readingAs(actor, access, parties) === null
    ? about.refuse(actor, action, number, 'not their request')
    : about.allow(actor, action, number);
}

/** Its agent and any admin, not its requester; refused without a word to anybody else. */
function forItsStaff(
  actor: Actor,
  access: SupportAccess,
  action: string,
  number: string,
  parties: RequestParties | null,
): Decision {
  if (parties === null) {
    return about.refuse(actor, action, number, 'no such request');
  }

  const reading = readingAs(actor, access, parties);

  return reading === 'AGENT' || reading === 'ADMIN'
    ? about.allow(actor, action, number)
    : about.refuse(actor, action, number, reading === null ? 'not their request' : 'the requester');
}

/** A portal System Administrator with an employee record: a person, not the system. */
function isAPersonWhoAdministers(actor: Actor): boolean {
  return actor.isSysAdmin && actor.employeeId !== null;
}
