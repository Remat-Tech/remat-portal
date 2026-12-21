/**
 * Routing a request: an admin choosing who works on it. #326, Support SRS SUP 11 to SUP 13,
 * SUP 16, TDD 5.
 */

import { InvalidSupportRequest, MAX_MESSAGE_LENGTH } from './request.js';
import type { Priority } from './setup.js';

/** Somebody a request could be routed to, with how busy they are (SUP 12). */
export interface AgentToChoose {
  employeeId: string;
  name: string;
  /** Their requests not yet Resolved or Closed. */
  open: number;
  /** False while they are marked away: shown, and never chosen. */
  available: boolean;
}

/** What the routing panel is built from. */
export interface RoutingChoices {
  /** Those available first, the least busy of them first. Never the requester (SUP 16). */
  agents: AgentToChoose[];
  /** Most urgent first. */
  priorities: Priority[];
  /**
   * Whether the admin may leave the agent a note. It goes into the chat as an internal note, which
   * a requester never writes, so not on a request of their own (#323).
   */
  mayNote: boolean;
}

/** What the routing panel sends. */
export interface Routing {
  agentId: string;
  /** Confirmed by the admin (SUP 13). */
  priority: string;
  note: string | null;
  /** The request's, as the admin last saw it (SUP 22). */
  version: number;
}

/** A request now somebody's. */
export interface RoutedRequest {
  number: string;
  agent: string;
}

/** What the panel sent, trimmed and checked for shape. */
export function readRouting(body: unknown): Routing {
  const { agentId, priority, note, version } =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};

  if (typeof agentId !== 'string' || !/^\d{1,18}$/.test(agentId)) {
    throw new InvalidSupportRequest('agentId', 'Choose an agent.');
  }
  if (typeof priority !== 'string' || priority === '') {
    throw new InvalidSupportRequest('priority', 'Choose a priority.');
  }
  if (note !== undefined && note !== null && typeof note !== 'string') {
    throw new InvalidSupportRequest('note', 'Write the note as text.');
  }
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new InvalidSupportRequest(
      'note',
      `Keep a note to ${MAX_MESSAGE_LENGTH.toLocaleString('en-GB')} characters.`,
    );
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new InvalidSupportRequest('version', 'Reload the request and route it again.');
  }

  return { agentId, priority, note: text === '' ? null : text, version };
}

/** The agent chosen cannot be given it, whatever the list said when it was opened. */
export class SupportAgentCannotTake extends Error {
  readonly field = 'agentId';

  constructor(message: string) {
    super(message);
    this.name = 'SupportAgentCannotTake';
  }
}

/** Somebody else changed the request first (SUP 22, TDD 11.1 STALE). Nothing was saved. */
export class SupportRequestChanged extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupportRequestChanged';
  }
}
