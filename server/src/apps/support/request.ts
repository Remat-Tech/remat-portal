/**
 * A request for technical help, as somebody raises it. #319, Support SRS SUP 01 to SUP 06,
 * TDD 4.2.
 */

import type { Priority } from './setup.js';

/**
 * Who is asking, from the portal's own records (SUP 02). Shown on the form and never typed: the
 * form sends none of it, and the request takes it from the record as it stands when it is raised.
 */
export interface Requester {
  employeeId: string;
  name: string;
  /** Their department's name, which the request keeps (SUP 03). */
  department: string;
  email: string;
  /** Their work mobile, which they keep themselves, or null where they have given none. */
  phone: string | null;
}

/** A request type as the form offers it. */
export interface OfferedType {
  id: string;
  name: string;
}

/** What the New request form is built from. */
export interface RequestForm {
  requester: Requester;
  /**
   * The types the admin offers, in their order (SUP 04, SUP 50). Retired ones are not offered.
   */
  types: OfferedType[];
  /**
   * The priorities the requester may suggest, each with what it means, most urgent first; or null
   * where the admin has turned suggesting off, and the form asks for none (SUP 05, SUP 52).
   */
  priorities: Priority[] | null;
}

/** The longest title a request may have (SUP 04). */
export const MAX_TITLE_LENGTH = 160;

/** The longest description a request may have (the user, 16 December 2026). */
export const MAX_DESCRIPTION_LENGTH = 5000;

/**
 * What the form sends: only what the requester chose and wrote. Who they are is never read from
 * it (SUP 02).
 */
export interface NewRequest {
  requestTypeId: string;
  title: string;
  description: string;
  /** The priority suggested, or null for none. */
  priority: string | null;
}

/** The seven statuses, fixed rather than kept as data (SUP 17). The database checks the same. */
export type Status =
  'NEW' | 'ASSIGNED' | 'IN_PROGRESS' | 'WAITING_ON_EMPLOYEE' | 'ON_HOLD' | 'RESOLVED' | 'CLOSED';

/**
 * A request as its confirmation shows it (SUP 06): its number, where it stands now, and what it is
 * about. #320.
 */
export interface RequestAtAGlance {
  number: string;
  status: Status;
  requestType: string;
}

/**
 * One of the requester's own requests, as a row of My requests shows it. #321, TDD 7.
 */
export interface MyRequest {
  number: string;
  title: string;
  requestType: string;
  /**
   * The confirmed priority's label; before the admin confirms one, the one suggested; null where
   * none was suggested, since the Low stored until then is nobody's choice (the user, 18 December
   * 2026).
   */
  priority: string | null;
  status: Status;
  createdAt: Date;
  /** The latest public message's time, or when it was raised where there is none (TDD 7). */
  updatedAt: Date;
  /** Public messages from somebody else since the requester last read it (SUP 42). */
  unread: number;
  /** The agent's first name while it waits on the requester, for the banner; null otherwise. */
  waitingOn: string | null;
  /** What was done, while it is Resolved; null otherwise. */
  resolution: string | null;
}

/** My requests: who is asking, from the portal, and every request they raised, newest first. */
export interface MyRequests {
  requester: Requester;
  requests: MyRequest[];
}

/** A request just raised: New, always. */
export interface RaisedRequest extends RequestAtAGlance {
  status: 'NEW';
}

/** A form that makes no sense, naming the box to fix. */
export class InvalidSupportRequest extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'InvalidSupportRequest';
    this.field = field;
  }
}

/**
 * What the form sent, trimmed and checked for shape. Whether the type and priority are offered is
 * the service's to check, against the lists as they are now. Any other field, such as a name or a
 * department, is ignored.
 */
export function readNewRequest(body: unknown): NewRequest {
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const { requestTypeId, title, description, priority } = fields;

  if (typeof requestTypeId !== 'string' || !/^\d{1,18}$/.test(requestTypeId)) {
    throw new InvalidSupportRequest('requestTypeId', 'Choose what the request is about.');
  }

  if (typeof title !== 'string' || title.trim() === '') {
    throw new InvalidSupportRequest('title', 'Give the request a short title.');
  }
  if (title.trim().length > MAX_TITLE_LENGTH) {
    throw new InvalidSupportRequest(
      'title',
      `Keep the title to ${String(MAX_TITLE_LENGTH)} characters. The detail goes in what's ` +
        'happening.',
    );
  }

  if (typeof description !== 'string' || description.trim() === '') {
    throw new InvalidSupportRequest('description', "Say what's happening, in your own words.");
  }
  if (description.trim().length > MAX_DESCRIPTION_LENGTH) {
    throw new InvalidSupportRequest(
      'description',
      `Keep what's happening to ${MAX_DESCRIPTION_LENGTH.toLocaleString('en-GB')} characters.`,
    );
  }

  if (priority !== undefined && priority !== null && typeof priority !== 'string') {
    throw new InvalidSupportRequest('priority', 'Choose one of the priorities, or none.');
  }

  return {
    requestTypeId,
    title: title.trim(),
    description: description.trim(),
    priority: typeof priority === 'string' && priority !== '' ? priority : null,
  };
}
