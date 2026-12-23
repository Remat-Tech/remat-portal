/**
 * A request for technical help, as somebody raises it. #319, Support SRS SUP 01 to SUP 06,
 * TDD 4.2.
 */

import type { Attachment } from './attachment.js';
import type { MessageVisibility, ReadingAs } from './policy.js';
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

/** One message in a request's conversation, as its reader sees it. #322. */
export interface ConversationMessage {
  id: string;
  /** Who wrote it, by name; an internal note's by first name, as the mockup heads one. */
  author: string;
  /** Whether the reader wrote it. */
  mine: boolean;
  /** An internal note, for agents and admins only. Always false for the requester (SUP 39). */
  internal: boolean;
  /** Empty where it is files alone (SUP 40). */
  body: string;
  files: Attachment[];
  at: Date;
  /** From somebody else, since the reader last read the conversation (SUP 42). */
  isNew: boolean;
}

/**
 * One request with its conversation, as its page shows it. #322, TDD 7. The description is not
 * among the messages: it is what the requester first said, and opens the conversation.
 */
export interface RequestPage extends RequestAtAGlance {
  title: string;
  description: string;
  /** Those sent with the request itself (#324). */
  files: Attachment[];
  /** As {@link MyRequest.priority}. */
  priority: string | null;
  /** Its code, to confirm it when routing from All requests (#329); null where nobody chose one. */
  priorityCode: string | null;
  createdAt: Date;
  /** Who raised it, by name. */
  requester: string;
  /** The one they were in as they raised it (SUP 03). #327. */
  department: string | null;
  /** Who has it, by name, or null where nobody has been given it. #329. */
  agent: string | null;
  /** As it stands, so that a move made from it can tell whether it has changed since (SUP 22). #328. */
  version: number;
  /** What the reader is to it, which decides the words the page uses. */
  reading: ReadingAs;
  /** In time order (SUP 37). */
  messages: ConversationMessage[];
}

/** The longest a message may be (the user, 21 December 2026). */
export const MAX_MESSAGE_LENGTH = 5000;

/** Nobody writes on a Closed request (the user, 21 December 2026). */
export class SupportRequestClosed extends Error {
  constructor() {
    super('This request was closed before your message was sent, so it was not added.');
    this.name = 'SupportRequestClosed';
  }
}

/** A message as the reply box sends it. */
export interface NewMessage {
  /** Null where it is files alone. */
  body: string | null;
  visibility: MessageVisibility;
}

/**
 * Whether what the reply box sent is a public reply or an internal note (SUP 38). Read before the
 * rest, since the policy asks a different question of each. A public reply unless it says
 * otherwise; anything it says that is neither is refused, never taken for a public reply.
 */
export function readVisibility(body: unknown): MessageVisibility {
  const { visibility } = fieldsOf(body);

  if (visibility === undefined || visibility === 'PUBLIC') {
    return 'PUBLIC';
  }
  if (visibility === 'INTERNAL') {
    return 'INTERNAL';
  }

  throw new InvalidSupportRequest('visibility', 'Choose a public reply or an internal note.');
}

/** What the reply box sent, trimmed. It needs text, or at least one file, or both (SUP 40). */
export function readMessage(body: unknown, withFiles: boolean): NewMessage {
  const visibility = readVisibility(body);
  const text = fieldsOf(body).body;
  const note = visibility === 'INTERNAL';

  if (typeof text !== 'string' || text.trim() === '') {
    if (withFiles) {
      return { body: null, visibility };
    }
    throw new InvalidSupportRequest(
      'body',
      note
        ? 'Write a note or attach a file before you add it.'
        : 'Write a reply or attach a file before you send it.',
    );
  }
  if (text.trim().length > MAX_MESSAGE_LENGTH) {
    throw new InvalidSupportRequest(
      'body',
      `Keep a ${note ? 'note' : 'reply'} to ${MAX_MESSAGE_LENGTH.toLocaleString('en-GB')} characters.`,
    );
  }

  return { body: text.trim(), visibility };
}

/** The last message the reader has seen, by its id. Ids are digits, as every BIGSERIAL is. */
export function readReadUpTo(body: unknown): string {
  const { messageId } = fieldsOf(body);

  if (typeof messageId !== 'string' || !/^\d{1,18}$/.test(messageId)) {
    throw new InvalidSupportRequest('messageId', 'Say which message was read last.');
  }

  return messageId;
}

function fieldsOf(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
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
  const { requestTypeId, title, description, priority } = fieldsOf(body);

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
