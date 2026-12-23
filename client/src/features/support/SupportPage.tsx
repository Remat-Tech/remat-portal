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
import { AgentConsole } from './AgentConsole';
import { MyRequests } from './MyRequests';
import { NewRequest } from './NewRequest';
import { RequestPage } from './RequestPage';
import { Submitted } from './Submitted';
import { type Console, SupportBar } from './SupportBar';

/** What Support is showing. */
export type SupportView =
  'mine' | 'new' | 'submitted' | 'requests' | 'incoming' | 'all' | 'settings' | 'roles' | 'queue';

/**
 * Support, the portal's requests to IT. #317, drawn from the user's mockups.
 *
 * Reached only under `npm run web` while it is being built (see `SUPPORT_OPEN` in App.tsx); a build
 * has no card and sends `#/support` back to the portal.
 *
 * Two consoles so far, each picked from the pill in the middle of the bar by whoever has more
 * than one: My requests at `#/support/mine`, everybody's, with its New request form at
 * `#/support/new` (#319), the confirmation after it at `#/support/submitted/<number>` (#320) and
 * each request's own page at `#/support/requests/<number>` (#322), with its chat at `/chat` under
 * that; the Agent Console, an agent's queue at `#/support/queue` with the request open beside it
 * at its number under that (#327); and the Admin Console, whose Incoming
 * tab is at `#/support/incoming` (an admin's, #325, with each request's own screen at its number under that, and its chat at `/chat`), whose Settings tab is at `#/support/settings` (an
 * admin's, #318) and whose Roles tab is at `#/support/roles` (a portal System Administrator's). `#/support` opens Incoming for an admin, My queue for an agent who is not one,
 * and My requests for everybody else (the user, 10 December 2026). Which are drawn is the server's answer, from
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
  const [asked, detail, part] = useSupportAddress().split('/');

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
    asked === 'requests' ||
    (asked === 'incoming' && views?.incoming === true) ||
    (asked === 'all' && views?.allRequests === true) ||
    (asked === 'settings' && views?.setUp === true) ||
    (asked === 'roles' && views?.manageRoles === true) ||
    (asked === 'queue' && views?.myQueue === true)
      ? asked
      : views?.incoming === true
        ? 'incoming'
        : views?.myQueue === true
          ? 'queue'
          : 'mine';

  const consoles: Console[] = [
    { id: 'requests', name: 'My requests', label: 'Support', href: '#/support/mine' },
  ];
  if (views?.myQueue === true) {
    consoles.unshift({
      id: 'agent',
      name: 'Agent console',
      label: 'Agent console',
      href: '#/support/queue',
    });
  }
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
          showing === 'mine' ||
          showing === 'new' ||
          showing === 'submitted' ||
          showing === 'requests'
            ? 'requests'
            : showing === 'queue'
              ? 'agent'
              : 'admin'
        }
      />

      <main className="support-page">
        {problem === undefined ? null : (
          <Notice problem={problem} retrying={loading} onRetry={load} />
        )}

        {/* Blank while the server is still answering, so My requests does not flash in front of
            the console an admin opens on. */}
        {views === undefined ? null : showing === 'mine' ? (
          <MyRequests initials={initials} onSignedOut={onSignedOut} />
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
        ) : showing === 'requests' ? (
          /* Keyed, so that nothing of one request, such as a reply half written, is ever on another. */
          <RequestPage
            key={detail ?? ''}
            number={detail ?? ''}
            chat={part === 'chat'}
            onSignedOut={onSignedOut}
          />
        ) : showing === 'queue' ? (
          <AgentConsole number={detail} chat={part === 'chat'} onSignedOut={onSignedOut} />
        ) : (
          <AdminConsole
            views={views}
            showing={showing}
            detail={detail}
            part={part}
            onSignedOut={onSignedOut}
          />
        )}
      </main>
    </div>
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
