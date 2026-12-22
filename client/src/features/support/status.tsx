import type { SupportStatus } from '../../api';

/** Where a request stands, by the names in SRS SUP 17, as agents and admins read them. */
const NAMES: Record<SupportStatus, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  WAITING_ON_EMPLOYEE: 'Waiting on Employee',
  ON_HOLD: 'On Hold',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

/** Where a request stands, as agents and admins read it. */
export function staffName(status: SupportStatus): string {
  return NAMES[status];
}

/**
 * Where a request stands, as its requester reads it: the same names, except that Waiting on
 * Employee is "Waiting on you", since they are the employee (#321; the user, 18 December 2026).
 */
export function statusForTheRequester(status: SupportStatus): string {
  return status === 'WAITING_ON_EMPLOYEE' ? 'Waiting on you' : NAMES[status];
}

/**
 * A status as a pill, drawn as the mockup draws it: New in the blues, Waiting on you outlined in
 * gold, Resolved in ink, and the rest grey; Closed quieter still (the user, 18 December 2026).
 * In the requester's words, unless it is an agent or an admin reading.
 */
export function StatusBadge({
  status,
  forStaff = false,
}: {
  status: SupportStatus;
  forStaff?: boolean;
}) {
  return (
    <span className={`support-status is-${status.toLowerCase().replaceAll('_', '-')}`}>
      {forStaff ? NAMES[status] : statusForTheRequester(status)}
    </span>
  );
}
