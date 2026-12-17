import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  isNotSignedIn,
  type Me,
  type SupportRaisedRequest,
  type SupportViews,
  supportViews,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { AdminConsole } from './AdminConsole';
import { NewRequest } from './NewRequest';
import { Submitted } from './Submitted';
import { type Console, SupportBar } from './SupportBar';

/** What Support is showing. */
export type SupportView = 'mine' | 'new' | 'submitted' | 'incoming' | 'settings' | 'roles';

/**
 * Support, the portal's requests to IT. #317, drawn from the user's mockups.
 *
 * Reached only under `npm run web` while it is being built (see `SUPPORT_OPEN` in App.tsx); a build
 * has no card and sends `#/support` back to the portal.
 *
 * Two consoles so far, each picked from the pill in the middle of the bar by whoever has more
 * than one: My requests at `#/support/mine`, everybody's, with its New request form at
 * `#/support/new` (#319) and the confirmation after it at `#/support/submitted/<number>` (#320),
 * and the Admin Console, whose Incoming
 * tab is at `#/support/incoming` (an admin's), whose Settings tab is at `#/support/settings` (an
 * admin's, #318) and whose Roles tab is at `#/support/roles` (a portal System Administrator's). `#/support` opens Incoming for an admin and My requests for everybody
 * else (the user, 10 December 2026). Which are drawn is the server's answer, from
 * `/api/support/me`, read on every load: an admin granted a minute ago has Incoming on their next.
 */
export function SupportPage({
  me,
  initials,
  onSignedOut,
}: {
  me: Me;
  initials: string;
  onSignedOut: () => void;
}) {
  const [asked, detail] = useSupportAddress().split('/');

  /* Undefined until the server has answered. */
  const [views, setViews] = useState<SupportViews | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  /* The request this page has just raised, for its confirmation. */
  const [raised, setRaised] = useState<SupportRaisedRequest | undefined>(undefined);

  const load = useCallback(() => {
    setLoading(true);

    supportViews()
      .then((found) => {
        setViews(found);
        setProblem(undefined);
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        setProblem(problemFrom(error));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [onSignedOut]);

  useEffect(load, [load]);

  /* For anybody without it, a view's address is the one they open on: it says nothing about a
     screen they cannot have, not even that it exists. */
  const showing: SupportView =
    asked === 'mine' ||
    asked === 'new' ||
    asked === 'submitted' ||
    (asked === 'incoming' && views?.incoming === true) ||
    (asked === 'settings' && views?.setUp === true) ||
    (asked === 'roles' && views?.manageRoles === true)
      ? asked
      : views?.incoming === true
        ? 'incoming'
        : 'mine';

  const consoles: Console[] = [
    { id: 'requests', name: 'My requests', label: 'Support', href: '#/support/mine' },
  ];
  if (views?.incoming === true || views?.manageRoles === true) {
    consoles.unshift({
      id: 'admin',
      name: 'Admin console',
      label: 'Admin console',
      href: views.incoming ? '#/support/incoming' : '#/support/roles',
    });
  }

  return (
    <div className="support">
      <SupportBar
        name={`${me.firstName} ${me.lastName}`}
        initials={initials}
        consoles={consoles}
        here={
          showing === 'mine' || showing === 'new' || showing === 'submitted' ? 'requests' : 'admin'
        }
      />

      <main className="support-page">
        {problem === undefined ? null : (
          <Notice problem={problem} retrying={loading} onRetry={load} />
        )}

        {/* Blank while the server is still answering, so My requests does not flash in front of
            the console an admin opens on. */}
        {views === undefined ? null : showing === 'mine' ? (
          <MyRequests />
        ) : showing === 'new' ? (
          <NewRequest
            initials={initials}
            onRaised={(now) => {
              setRaised(now);
              window.location.replace(`#/support/submitted/${now.number}`);
            }}
            onSignedOut={onSignedOut}
          />
        ) : showing === 'submitted' ? (
          <Submitted number={detail ?? ''} raised={raised} onSignedOut={onSignedOut} />
        ) : (
          <AdminConsole views={views} showing={showing} onSignedOut={onSignedOut} />
        )}
      </main>
    </div>
  );
}

/**
 * Where My requests will be (#321). The New request button is already where the mockup draws it,
 * top right (#319).
 */
function MyRequests() {
  return (
    <section className="support-panel">
      <div className="support-title-row support-title-split">
        <h1 className="support-title">My requests</h1>
        <a className="support-button is-ink support-new" href="#/support/new">
          <span aria-hidden="true">+</span> New request
        </a>
      </div>
      <p className="support-empty">Support is being built. Your requests will open here.</p>
    </section>
  );
}

/**
 * What the address asks for: what follows `#/support/`, such as `mine` or
 * `submitted/SUP-2026-000001`; empty for `#/support` itself.
 */
function useSupportAddress(): string {
  return useSyncExternalStore(subscribe, supportPathInTheAddress, () => '');
}

function subscribe(changed: () => void): () => void {
  window.addEventListener('hashchange', changed);

  return () => {
    window.removeEventListener('hashchange', changed);
  };
}

function supportPathInTheAddress(): string {
  const path = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';

  return path.replace(/^support\/?/, '');
}
