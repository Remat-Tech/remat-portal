/**
 * The queues requests are worked from. Incoming, an admin's: every request nobody has routed yet.
 * #325, Support SRS SUP 08 to SUP 10, TDD 7.
 */

import type { Attachment } from './attachment.js';
import type { Status } from './request.js';

/** One request waiting to be routed, with all an admin needs to route it (SUP 10). */
export interface IncomingRequest {
  number: string;
  title: string;
  description: string;
  requester: string;
  /** The one they were in as they raised it (SUP 03). */
  department: string | null;
  requestType: string;
  /** Confirmed, else suggested, else null: nobody chose one, so it waits as Low. */
  priority: string | null;
  /** Its code, to choose it in the routing panel (#326). */
  priorityCode: string | null;
  /** Whether an admin has confirmed it, as on a request that has been with an agent. */
  priorityConfirmed: boolean;
  /**
   * Since when it has waited on an admin: when it was raised, or, once an agent has handed it back,
   * when they did (the user, 21 December 2026).
   */
  waitingSince: Date;
  /** Who handed it back and why (SUP 23), or null where nobody has. */
  returned: { by: string; reason: string } | null;
  /** As it stands, so that routing it can tell whether it has changed since (SUP 22). #326. */
  version: number;
  /** Those sent with the request itself. */
  files: Attachment[];
  /** Messages from somebody else that this admin has not read. */
  unread: number;
}

/** One request in an agent's queue (TDD 7, My queue). #327. */
export interface QueuedRequest {
  number: string;
  title: string;
  /** Confirmed, as routing always does. */
  priority: string;
  status: Status;
  /** Messages from anybody else, internal notes included, since the agent last read it (the
   * user, 22 December 2026). */
  unread: number;
  /**
   * Whether the next move is theirs: every Assigned or In Progress request, and one waiting on
   * somebody else once there is something new on it (the user, 22 December 2026).
   */
  needsAction: boolean;
}

/** The incoming queue, most urgent first and then longest waiting, with its counts (SUP 09). */
export interface IncomingQueue {
  unrouted: number;
  /** The longest any of them has waited, or null where there are none. */
  oldestSince: Date | null;
  returned: number;
  /** Asked for by an agent and not yet acted on (SUP 24). Those stay with the agent. */
  escalations: number;
  requests: IncomingRequest[];
}
