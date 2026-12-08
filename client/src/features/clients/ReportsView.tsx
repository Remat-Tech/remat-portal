import { MyCeoReports } from './CeoReports';
import { MeetingReports } from './MeetingReports';

/**
 * Reports, at `#/clients/reports`: a tab of their own, for anybody with a role. An
 * associate's own meeting reports; for a BD manager, the shared ones (#291) and their own to the
 * CEO (#292).
 */
export function ReportsView({ onSignedOut }: { onSignedOut: () => void }) {
  return (
    <section className="clients-reports-view" aria-label="Reports">
      <MeetingReports onSignedOut={onSignedOut} />
      <MyCeoReports onSignedOut={onSignedOut} />
    </section>
  );
}
