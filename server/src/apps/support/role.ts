/**
 * Who works in support: its two granted roles. #317, Support SRS SUP 63, TDD 4.5.
 *
 * An agent works on the requests assigned to them; an admin routes requests and keeps the
 * system. Granted by a portal System Administrator and nobody else (SRS open item 1, TDD 17
 * item 1). A person holds each role once at a time, and may hold both. A grant is ended, never
 * deleted, so the rows are the history of who held what and who decided it.
 */

/** The two roles, and nothing else is assignable. */
export const SUPPORT_ROLES = ['ADMIN', 'AGENT'] as const;

export type SupportRole = (typeof SUPPORT_ROLES)[number];

/** Why a grant ended: withdrawn on the roles screen, or because the holder left (SUP 66). */
export type EndedReason = 'REVOKED' | 'LEFT';

/** One grant, live or ended. */
export interface Grant {
  id: string;
  employeeId: string;
  role: SupportRole;
  grantedBy: string;
  grantedAt: Date;
  endedAt: Date | null;
  /** Null where it ended because the holder left and nobody acted. */
  endedBy: string | null;
  endedReason: EndedReason | null;
}

/** What the roles screen asks for. */
export interface GrantRequest {
  employeeId: string;
  role: SupportRole;
}

/** The request body, checked. */
export class InvalidSupportGrant extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'InvalidSupportGrant';
    this.field = field;
  }
}

/** What the roles screen sent, checked. Ids are digits, as every BIGSERIAL is. */
export function readGrantRequest(body: unknown): GrantRequest {
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const { employeeId, role } = fields;

  if (typeof employeeId !== 'string' || !/^\d{1,18}$/.test(employeeId)) {
    throw new InvalidSupportGrant('employeeId', 'Choose who to grant the role to.');
  }
  if (typeof role !== 'string' || !(SUPPORT_ROLES as readonly string[]).includes(role)) {
    throw new InvalidSupportGrant('role', 'Choose admin or agent.');
  }

  return { employeeId, role: role as SupportRole };
}

/** They already hold it, and a person holds each role once at a time. */
export class SupportRoleAlreadyHeld extends Error {
  constructor(name: string, role: SupportRole) {
    super(`${name} is already ${articled(role)} in support.`);
    this.name = 'SupportRoleAlreadyHeld';
  }
}

/** Granted only to somebody at the company today. */
export class SupportGranteeNotCurrent extends Error {
  constructor(name: string) {
    super(
      `${name} is not at the company today, so cannot be given a role in support. ` +
        'Choose somebody who is.',
    );
    this.name = 'SupportGranteeNotCurrent';
  }
}

/** Ending a grant twice would rewrite who ended it and when. */
export class SupportGrantAlreadyEnded extends Error {
  constructor() {
    super('That role has already ended. Refresh the page to see who holds what now.');
    this.name = 'SupportGrantAlreadyEnded';
  }
}

/** No such grant. */
export class SupportGrantNotFound extends Error {
  constructor() {
    super('No role in support matches that. Refresh the page to see who holds what now.');
    this.name = 'SupportGrantNotFound';
  }
}

/** The person named is nobody with a record. */
export class SupportGranteeNotFound extends Error {
  constructor() {
    super('Nobody with that record could be found. Choose somebody from the list.');
    this.name = 'SupportGranteeNotFound';
  }
}

function articled(role: SupportRole): string {
  return role === 'ADMIN' ? 'an admin' : 'an agent';
}
