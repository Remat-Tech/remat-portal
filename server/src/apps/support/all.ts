/**
 * All requests: every request in every status, with search and filters, for an admin's oversight.
 * #329, Support SRS 13.2 (All requests), TDD 7 and 11 (`GET /api/support/requests`).
 *
 * Newest first, twenty to a page, Closed included (the user, 23 December 2026).
 */

import { InvalidSupportRequest, type Status } from './request.js';

/** How many are listed at a time, as in Incoming (the user, 21 December 2026). */
export const ALL_PAGE_SIZE = 20;

const STATUSES: readonly Status[] = [
  'NEW',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
];

/** The longest a search may be. */
const MAX_SEARCH = 200;

/** What the list is narrowed to. Each is left out where it is not set. */
export interface AllFilters {
  status: Status | null;
  /** An agent's employee id, or 'none' for those nobody has been given. */
  agent: string | null;
  /** By the name the request kept (SUP 03). */
  department: string | null;
  typeId: string | null;
  priority: string | null;
  /** Raised on or after this day, and on or before the other: `YYYY-MM-DD`. */
  from: string | null;
  to: string | null;
  /** In its number, title, description or its requester's name. */
  search: string | null;
  /** From 1. */
  page: number;
}

/** What the address's query string asks for, checked for shape; anything else is refused. */
export function readAllFilters(query: Record<string, unknown>): AllFilters {
  const one = (name: string): string | null => {
    const value = query[name];
    if (value === undefined || value === '') {
      return null;
    }
    if (typeof value !== 'string') {
      throw new InvalidSupportRequest(name, 'Choose one.');
    }

    return value;
  };

  const status = one('status');
  if (status !== null && !(STATUSES as readonly string[]).includes(status)) {
    throw new InvalidSupportRequest('status', 'Choose a status from the list.');
  }

  const agent = one('agent');
  if (agent !== null && agent !== 'none' && !/^\d{1,18}$/.test(agent)) {
    throw new InvalidSupportRequest('agent', 'Choose an agent from the list.');
  }

  const typeId = one('type');
  if (typeId !== null && !/^\d{1,18}$/.test(typeId)) {
    throw new InvalidSupportRequest('type', 'Choose a type from the list.');
  }

  const from = day(one('from'), 'from');
  const to = day(one('to'), 'to');
  if (from !== null && to !== null && from > to) {
    throw new InvalidSupportRequest('to', 'The end of the range comes before its start.');
  }

  const search = one('q')?.trim() ?? '';
  if (search.length > MAX_SEARCH) {
    throw new InvalidSupportRequest('q', `Keep a search to ${String(MAX_SEARCH)} characters.`);
  }

  const asked = one('page') ?? '1';
  if (!/^\d{1,6}$/.test(asked) || Number(asked) < 1) {
    throw new InvalidSupportRequest('page', 'Ask for a page from 1.');
  }

  return {
    status: status as Status | null,
    agent,
    department: one('department'),
    typeId,
    priority: one('priority'),
    from,
    to,
    search: search === '' ? null : search,
    page: Number(asked),
  };
}

/** A real day, as a date field sends it, or null. */
function day(value: string | null, field: string): string | null {
  if (value === null) {
    return null;
  }

  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
  if (at === undefined || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value) {
    throw new InvalidSupportRequest(field, 'Enter a date.');
  }

  return value;
}

/** One request in the list. */
export interface ListedRequest {
  number: string;
  title: string;
  status: Status;
  /** Confirmed, else suggested, else null: nobody chose one. */
  priority: string | null;
  requester: string;
  department: string | null;
  requestType: string;
  /** Who has it, or null where nobody has been given it. */
  agent: string | null;
  createdAt: Date;
  /** A New request not routed within the unrouted reminder time (the user, 23 December 2026). */
  waitingTooLong: boolean;
  /** Why it is on hold, where it is. */
  onHoldReason: string | null;
  /** How many times its requester has reopened it (SUP 30). */
  reopened: number;
}

/** What each filter can be set to. */
export interface AllChoices {
  /** Whoever holds the agent role, and whoever has been given a request. */
  agents: { employeeId: string; name: string }[];
  departments: string[];
  types: { id: string; name: string }[];
  priorities: { code: string; label: string }[];
}

/** A page of the list, with how many there are in all and what each filter can be. */
export interface AllRequests {
  requests: ListedRequest[];
  total: number;
  page: number;
  pageSize: number;
  choices: AllChoices;
}
