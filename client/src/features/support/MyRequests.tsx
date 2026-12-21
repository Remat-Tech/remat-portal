import { useCallback, useEffect, useState } from 'react';
import {
  isNotSignedIn,
  type SupportMyRequest,
  type SupportMyRequests,
  supportMyRequests,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { breakableEmail } from './NewRequest';
import { StatusBadge } from './status';

/**
 * My requests: everybody's own, and nobody else's (SUP 64). #321, drawn from the user's mockup.
 *
 * The profile card on the left says who is asking, from the portal; the list on the right holds
 * their requests, newest first, with Open, Closed and All, a search by number or title, and a
 * banner for each request waiting on them, whatever is chosen, so none is out of sight (the user,
 * 18 December 2026). On a phone the card sits above the list.
 *
 * The server sends them all at once, as one person's requests are few, and the filters and the
 * search work on what it sent.
 */
export function MyRequests({
  initials,
  onSignedOut,
}: {
  /** The signed-in person's, as the bar shows them. */
  initials: string;
  onSignedOut: () => void;
}) {
  const [mine, setMine] = useState<SupportMyRequests | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [showing, setShowing] = useState<Showing>('open');
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    setLoading(true);

    supportMyRequests()
      .then((found) => {
        setMine(found);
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

  /* A request waiting on them always has an agent: the database holds every request past New
     and not yet Resolved to one (TDD 4.2, t_new_unassigned). */
  const waiting =
    mine?.requests.filter(
      (one): one is SupportMyRequest & { waitingOn: string } => one.waitingOn !== null,
    ) ?? [];
  const shown = mine === undefined ? [] : chosen(mine.requests, showing, search);

  return (
    <div className="support-mine">
      {mine === undefined ? (
        loading ? (
          <div className="skeleton support-profile-skeleton" aria-hidden="true" />
        ) : null
      ) : (
        <Profile mine={mine} initials={initials} />
      )}

      <section className="support-panel support-mine-list" aria-labelledby="support-mine-title">
        <div className="support-title-row support-title-split">
          <h1 id="support-mine-title" className="support-title">
            My requests
          </h1>
          <a className="support-button is-ink support-new" href="#/support/new">
            <span aria-hidden="true">+</span> New request
          </a>
        </div>

        <div className="support-mine-tools">
          <div className="support-filters" role="group" aria-label="Show">
            {SHOWINGS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="support-filter"
                aria-pressed={showing === value}
                onClick={() => {
                  setShowing(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {/* A search box has no heading to put a hint beside, so it keeps its placeholder. */}
          <input
            className="support-input support-search"
            type="search"
            aria-label="Search my requests"
            placeholder="Search by number or keyword"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>

        {problem === undefined ? null : (
          <Notice problem={problem} retrying={loading} onRetry={load} />
        )}

        {waiting.length === 0 ? null : (
          <ul className="support-banners">
            {waiting.map((one) => (
              <WaitingBanner key={one.number} request={one} />
            ))}
          </ul>
        )}

        {mine === undefined ? (
          loading ? (
            <Skeletons />
          ) : null
        ) : shown.length === 0 ? (
          <p className="support-empty">{nothingFound(mine.requests.length, showing, search)}</p>
        ) : (
          <ul className="support-requests" aria-busy={loading}>
            {shown.map((one) => (
              <Row key={one.number} request={one} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type Showing = 'open' | 'closed' | 'all';

const SHOWINGS: [Showing, string][] = [
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['all', 'All'],
];

/** Open is everything not yet Closed, Resolved included, as the mockup lists it. */
function isOpen(request: SupportMyRequest): boolean {
  return request.status !== 'CLOSED';
}

/** The requests the filter and the search leave, by number or title (the user, 18 December 2026). */
function chosen(
  requests: SupportMyRequest[],
  showing: Showing,
  search: string,
): SupportMyRequest[] {
  const asked = search.trim().toLocaleLowerCase();

  return requests.filter(
    (one) =>
      (showing === 'all' || (showing === 'open') === isOpen(one)) &&
      (asked === '' ||
        one.number.toLocaleLowerCase().includes(asked) ||
        one.title.toLocaleLowerCase().includes(asked)),
  );
}

/**
 * What to say when nothing is listed: the issue's sentence for somebody with no requests yet, and
 * otherwise what found nothing (the user, 18 December 2026).
 */
function nothingFound(total: number, showing: Showing, search: string): string {
  if (total === 0) {
    return 'Requests you make will show up here.';
  }

  const which = showing === 'all' ? '' : `${showing} `;
  const asked = search.trim();

  return asked === '' ? `No ${which}requests.` : `No ${which}requests match “${asked}”.`;
}

/** Who is asking, from the portal: the card on the left of the mockup. */
function Profile({ mine, initials }: { mine: SupportMyRequests; initials: string }) {
  const { requester } = mine;

  return (
    <aside className="support-panel support-profile" aria-label="Your details">
      <span className="support-avatar support-profile-avatar" aria-hidden="true">
        {initials}
      </span>
      <p className="support-profile-name">{requester.name}</p>
      <p className="support-profile-department">{requester.department}</p>

      <dl className="support-profile-facts">
        <div>
          <dt>Email</dt>
          <dd>{breakableEmail(requester.email)}</dd>
        </div>
        {requester.phone === null ? null : (
          <div>
            <dt>Phone</dt>
            <dd>{requester.phone}</dd>
          </div>
        )}
        <div>
          <dt>Open requests</dt>
          <dd>{mine.requests.filter(isOpen).length}</dd>
        </div>
      </dl>

      <p className="support-profile-source">From your portal profile.</p>
    </aside>
  );
}

/** "Kofi needs more information on SUP-2026-000123.", with the way to answer. */
function WaitingBanner({ request }: { request: SupportMyRequest & { waitingOn: string } }) {
  return (
    <li className="support-banner">
      <span className="support-banner-mark" aria-hidden="true" />
      <p>
        {request.waitingOn} needs more information on{' '}
        <span className="support-number">{request.number}</span>.
      </p>
      <a href={chatAddress(request.number)}>
        Reply<span className="visually-hidden"> on {request.number}</span>
      </a>
    </li>
  );
}

/** One request: the whole row opens it. */
function Row({ request }: { request: SupportMyRequest }) {
  const resolved = request.status === 'RESOLVED';

  return (
    <li>
      <a
        className={`support-request${request.status === 'WAITING_ON_EMPLOYEE' ? ' is-waiting' : ''}`}
        href={requestAddress(request.number)}
      >
        <span className="support-request-head">
          <span className="support-request-text">
            <span className="support-number">{request.number}</span>
            <span className="support-request-title">{request.title}</span>
            {/* The mockup's Resolved row says what was done in place of the dates. */}
            {resolved ? null : (
              <span className="support-request-when">
                Created {dayInWords(request.createdAt)} · Updated{' '}
                {updateInWords(request.createdAt, request.updatedAt)}
              </span>
            )}
          </span>

          <span className="support-request-tags">
            {resolved ? null : (
              <>
                <span className="support-facet">{request.requestType}</span>
                {request.priority === null ? null : (
                  <span className="support-facet">{request.priority}</span>
                )}
              </>
            )}
            <StatusBadge status={request.status} />
            {request.unread === 0 ? null : (
              <span className="support-unread">
                {request.unread}
                <span className="visually-hidden">
                  {request.unread === 1 ? ' new reply' : ' new replies'}
                </span>
              </span>
            )}
          </span>
        </span>

        {/* Until #334 adds Confirm and Reopen (the user, 18 December 2026). */}
        {resolved && request.resolution !== null ? (
          <span className="support-done">
            <strong>What was done:</strong> {request.resolution}
          </span>
        ) : null}
      </a>
    </li>
  );
}

/** The shape of the list while it is on its way. */
function Skeletons() {
  return (
    <ul className="support-requests" aria-hidden="true">
      {[0, 1, 2].map((one) => (
        <li key={one} className="skeleton support-request-skeleton" />
      ))}
    </ul>
  );
}

/** Where a request opens: its own page, RequestPage.tsx (#322). */
export function requestAddress(number: string): string {
  return `#/support/requests/${number}`;
}

/** Where its chat opens: straight to the question, from the Reply on a waiting request's banner. */
export function chatAddress(number: string): string {
  return `${requestAddress(number)}/chat`;
}

/** "today", "yesterday", or the day, as the reader's own browser writes one, "21 Nov". */
export function dayInWords(iso: string, now = new Date()): string {
  const at = new Date(iso);

  if (Number.isNaN(at.getTime())) {
    return iso;
  }
  if (sameDay(at, now)) {
    return 'today';
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) {
    return 'yesterday';
  }

  return at.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/**
 * When it last moved, as the mockup says it: "just now", "25m ago" or "2h ago" earlier today,
 * and otherwise as {@link dayInWords}. A request nobody has written on since it was raised says
 * the same as its Created, as the mockup's "Created today · Updated today".
 */
export function updateInWords(createdIso: string, updatedIso: string, now = new Date()): string {
  const at = new Date(updatedIso);

  if (updatedIso === createdIso || Number.isNaN(at.getTime()) || !sameDay(at, now)) {
    return dayInWords(updatedIso, now);
  }

  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);

  if (minutes < 1) {
    return 'just now';
  }

  return minutes < 60 ? `${String(minutes)}m ago` : `${String(Math.floor(minutes / 60))}h ago`;
}

function sameDay(one: Date, other: Date): boolean {
  return (
    one.getFullYear() === other.getFullYear() &&
    one.getMonth() === other.getMonth() &&
    one.getDate() === other.getDate()
  );
}
