import type { SupportStatus } from '../../api';

/**
 * Where a request stands, as its requester reads it: the names in SRS SUP 17, except that
 * Waiting on Employee is "Waiting on you", since they are the employee (#321; the user,
 * 18 December 2026).
 */
const FOR_THE_REQUESTER: Record<SupportStatus, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  WAITING_ON_EMPLOYEE: 'Waiting on you',
  ON_HOLD: 'On Hold',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

export function statusForTheRequester(status: SupportStatus): string {
  return FOR_THE_REQUESTER[status];
}

/**
 * A status as a pill, drawn as the mockup draws it: New in the blues, Waiting on you outlined in
 * gold, Resolved in ink, and the rest grey; Closed quieter still (the user, 18 December 2026).
 */
export function StatusBadge({ status }: { status: SupportStatus }) {
  return (
    <span className={`support-status is-${status.toLowerCase().replaceAll('_', '-')}`}>
      {statusForTheRequester(status)}
    </span>
  );
}
