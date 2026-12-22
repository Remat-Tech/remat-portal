/**
 * Moving a request on: the moves an agent or an admin makes from its page, and its history. #328,
 * Support SRS SUP 17 to SUP 22, TDD 5.
 *
 * The graph itself is the database's (`support_ticket_moves_by_the_graph`); this is the part of it
 * the workspace offers so far. Putting a request on hold comes with #332, resolving it with #333,
 * returning it with #330 and the requester's own moves with #334 (the user, 22 December 2026).
 */

import { InvalidSupportRequest, MAX_MESSAGE_LENGTH, type Status } from './request.js';

/** From each status, where the workspace may move it. */
const MOVES: Partial<Record<Status, readonly Status[]>> = {
  ASSIGNED: ['IN_PROGRESS'],
  IN_PROGRESS: ['WAITING_ON_EMPLOYEE'],
  WAITING_ON_EMPLOYEE: ['IN_PROGRESS'],
  ON_HOLD: ['IN_PROGRESS'],
};

/** Whether the workspace moves a request from one status to the other. */
export function isAMove(from: Status, to: Status): boolean {
  return MOVES[from]?.includes(to) ?? false;
}

const STATUSES: readonly Status[] = [
  'NEW',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
];

/** What a status button sends. */
export interface MoveAsked {
  toStatus: Status;
  /**
   * What is asked of the employee, sent to them as a public reply, where it moves to Waiting on
   * Employee (SRS section 5); null for any other move.
   */
  message: string | null;
  /** The request's, as they last saw it (SUP 22). */
  version: number;
}

/** What was sent, checked for shape. Whether the move is allowed is the service's to say. */
export function readMove(body: unknown): MoveAsked {
  const { toStatus, message, version } =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};

  if (typeof toStatus !== 'string' || !(STATUSES as readonly string[]).includes(toStatus)) {
    throw new InvalidSupportRequest('toStatus', 'Choose where the request goes next.');
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new InvalidSupportRequest('version', 'Reload the request and try again.');
  }

  const to = toStatus as Status;
  if (to !== 'WAITING_ON_EMPLOYEE') {
    return { toStatus: to, message: null, version };
  }

  const text = typeof message === 'string' ? message.trim() : '';
  if (text === '') {
    throw new InvalidSupportRequest('message', 'Write what you need from them.');
  }
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new InvalidSupportRequest(
      'message',
      `Keep a message to ${MAX_MESSAGE_LENGTH.toLocaleString('en-GB')} characters.`,
    );
  }

  return { toStatus: to, message: text, version };
}

/** A move the request cannot make from where it stands (SUP 18, TDD 11.1 BAD_MOVE). */
export class SupportBadMove extends Error {
  constructor(from: Status, to: Status) {
    super(`A request that is ${STATUS_NAMES[from]} cannot be moved to ${STATUS_NAMES[to]} here.`);
    this.name = 'SupportBadMove';
  }
}

/** Every status by the name SUP 17 gives it. */
export const STATUS_NAMES: Record<Status, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  WAITING_ON_EMPLOYEE: 'Waiting on Employee',
  ON_HOLD: 'On Hold',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

/** One move in a request's history (SUP 21), as its workspace shows it. */
export interface StatusChange {
  /** Null on the row that raised it. */
  from: Status | null;
  to: Status;
  /** Who made it, by name; null where the system did. */
  by: string | null;
  as: 'EMPLOYEE' | 'AGENT' | 'ADMIN' | 'SYSTEM';
  at: Date;
  note: string | null;
}
