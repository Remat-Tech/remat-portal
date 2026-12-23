import type { SupportViews } from '../../api';
import { AllRequests, useAllRequests } from './AllRequests';
import { Incoming, useIncoming } from './Incoming';
import { RolesView } from './RolesView';
import { SettingsView } from './SettingsView';
import type { SupportView } from './SupportPage';

/**
 * The Admin Console, from the user's mockups: a row of tabs over the panel that holds the one
 * open. #317.
 *
 * Only the tabs that work are drawn (the user, 10 December 2026): Incoming, All requests (#329)
 * and Settings (#318) for an admin, and Roles at the end of the row for a portal System Administrator, who sees only that one if they are not
 * an admin too. The mockups' other tabs come with their own issues.
 */
export function AdminConsole({
  views,
  showing,
  detail,
  part,
  onSignedOut,
}: {
  views: SupportViews;
  showing: Exclude<SupportView, 'mine' | 'new' | 'queue'>;
  /** What the address asks for in it, such as the number of an incoming request. */
  detail: string | undefined;
  /** What it asks for of that one: `chat`, for its chat. */
  part: string | undefined;
  onSignedOut: () => void;
}) {
  const incoming = useIncoming(views.incoming, `${showing}/${detail ?? ''}`, onSignedOut);
  const unrouted = incoming.queue?.unrouted ?? 0;
  const all = useAllRequests(
    views.allRequests && showing === 'all' && detail === undefined,
    onSignedOut,
  );

  return (
    <>
      {/* Going to another tab puts away what was said about the last request routed. */}
      <nav
        className="support-tabs"
        aria-label="Admin console"
        onClick={() => {
          incoming.setRouted(undefined);
          all.setRouted(undefined);
        }}
      >
        {views.incoming ? (
          <a href="#/support/incoming" aria-current={showing === 'incoming' ? 'page' : undefined}>
            Incoming
            {unrouted === 0 ? null : (
              <span className="support-tab-count">
                {unrouted}
                <span className="visually-hidden"> to route</span>
              </span>
            )}
          </a>
        ) : null}
        {views.allRequests ? (
          <a href="#/support/all" aria-current={showing === 'all' ? 'page' : undefined}>
            All requests
          </a>
        ) : null}
        {views.setUp ? (
          <a href="#/support/settings" aria-current={showing === 'settings' ? 'page' : undefined}>
            Settings
          </a>
        ) : null}
        {views.manageRoles ? (
          <a href="#/support/roles" aria-current={showing === 'roles' ? 'page' : undefined}>
            Roles
          </a>
        ) : null}
      </nav>

      <section className="support-panel">
        {showing === 'roles' ? (
          <RolesView onSignedOut={onSignedOut} />
        ) : showing === 'settings' ? (
          <SettingsView onSignedOut={onSignedOut} />
        ) : showing === 'all' ? (
          <AllRequests all={all} number={detail} chat={part === 'chat'} onSignedOut={onSignedOut} />
        ) : (
          <Incoming
            incoming={incoming}
            number={detail}
            chat={part === 'chat'}
            onSignedOut={onSignedOut}
          />
        )}
      </section>
    </>
  );
}
