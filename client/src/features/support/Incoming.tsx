import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  isNotSignedIn,
  supportIncoming,
  type SupportIncomingQueue,
  type SupportIncomingRequest,
  supportRequestPage,
  type SupportRequestPage,
  type SupportRoutedRequest,
} from '../../api';
import { Icon } from '../../Icon';
import { Notice, type Problem, problemFrom } from '../../problem';
import { SentFiles } from './Files';
import { ChatBelow } from './RequestPage';
import { RouteToAgent } from './RouteToAgent';
import { StatusBadge } from './status';

/** How many are listed at a time (the user, 21 December 2026); All requests too (#329). */
export const PAGE_SIZE = 20;

/** The incoming queue as the console holds it: its tab shows the count, and its panel the rest. */
export interface IncomingState {
  queue: SupportIncomingQueue | undefined;
  problem: Problem | undefined;
  loading: boolean;
  load: () => void;
  /** The page of the list they are on, from 0: kept here, so a request goes back to it. */
  page: number;
  setPage: (page: number) => void;
  /** The one just routed, which the list says until they go on to something else. #326. */
  routed: SupportRoutedRequest | undefined;
  setRouted: (routed: SupportRoutedRequest | undefined) => void;
}

/**
 * Reads the incoming queue, where this person has one, and again on each screen of the console they
 * go to, so each shows what is there now. #325.
 */
export function useIncoming(mine: boolean, screen: string, onSignedOut: () => void): IncomingState {
  const [queue, setQueue] = useState<SupportIncomingQueue | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(mine);
  const [pageAt, setPage] = useState(0);
  const [routed, setRouted] = useState<SupportRoutedRequest | undefined>(undefined);

  const load = useCallback(() => {
    if (!mine) {
      return;
    }
    setLoading(true);

    supportIncoming()
      .then((found) => {
        setQueue(found);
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
  }, [mine, onSignedOut]);

  useEffect(load, [load, screen]);

  /* The last there is, once enough have been routed that theirs has gone. */
  const pages = Math.max(1, Math.ceil((queue?.requests.length ?? 0) / PAGE_SIZE));

  return {
    queue,
    problem,
    loading,
    load,
    page: Math.min(pageAt, pages - 1),
    setPage,
    routed,
    setRouted: (now) => {
      setRouted(now);
      /* Off the list at once, rather than when it is next read. */
      if (now !== undefined && queue !== undefined) {
        const requests = queue.requests.filter((one) => one.number !== now.number);
        setQueue({ ...queue, requests, unrouted: requests.length });
      }
    },
  };
}

/**
 * Incoming: every request nobody has routed yet, most urgent first and then longest waiting. #325,
 * SRS SUP 08 to SUP 10, drawn from the user's Admin Console mockup.
 *
 * One chosen opens on its own screen in place of the list, at `#/support/incoming/<number>`, as
 * one does from My requests, and goes back to the full list; its chat opens at its foot, at `/chat`
 * under that (the user, 21 December 2026). It can be routed to an agent (#326), and then it leaves
 * the list; what else can be done with it comes with its own issues.
 */
export function Incoming({
  incoming: { queue, problem, loading, load, page, setPage, routed, setRouted },
  number,
  chat,
  onSignedOut,
}: {
  incoming: IncomingState;
  /** The one the address names. The list is shown for one that is no longer in it. */
  number: string | undefined;
  /** Whether that one's chat is open, at its foot. */
  chat: boolean;
  onSignedOut: () => void;
}) {
  const open = queue?.requests.find((one) => one.number === number);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [number, page]);

  const shown = queue?.requests.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) ?? [];

  const notice =
    problem === undefined ? null : <Notice problem={problem} retrying={loading} onRetry={load} />;

  if (open !== undefined) {
    return (
      <OpenRequest
        key={open.number}
        request={open}
        chat={chat}
        isOldest={open.waitingSince === queue?.oldestSince}
        notice={notice}
        onRouted={(now) => {
          setRouted(now);
          window.location.replace(INCOMING);
        }}
        onChanged={load}
        onSignedOut={onSignedOut}
      />
    );
  }

  return (
    <>
      <h1 className="support-title">Incoming</h1>

      {routed === undefined ? null : (
        <p className="support-routed" role="status">
          {routed.number} routed to {routed.agent}.
        </p>
      )}

      {notice}

      {queue === undefined ? (
        loading ? (
          <div className="skeleton support-incoming-skeleton" aria-hidden="true" />
        ) : null
      ) : (
        <>
          <Counts queue={queue} />

          {queue.requests.length === 0 ? (
            <p className="support-empty">New requests will show up here.</p>
          ) : (
            <section aria-labelledby="support-unrouted">
              <h2 id="support-unrouted" className="support-label">
                Unrouted · most urgent and oldest first
              </h2>
              <ul className="support-requests support-incoming-list" aria-busy={loading}>
                {shown.map((one) => (
                  <IncomingRow
                    key={one.number}
                    request={one}
                    isOldest={one.waitingSince === queue.oldestSince}
                    onOpen={() => {
                      setRouted(undefined);
                    }}
                  />
                ))}
              </ul>
              {queue.requests.length <= PAGE_SIZE ? null : (
                <Pager page={page} total={queue.requests.length} onPage={setPage} />
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}

/** The way from page to page, as the audit log's. Only where there is more than one. */
export function Pager({
  page,
  total,
  onPage,
}: {
  /** From 0. */
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const before = page * PAGE_SIZE;
  const upTo = Math.min(before + PAGE_SIZE, total);

  return (
    <nav className="pager support-pager" aria-label="Pages of requests">
      <span role="status">
        {before + 1} to {upTo} of {total}
      </span>
      <button
        type="button"
        className="iconic"
        disabled={page === 0}
        onClick={() => {
          onPage(page - 1);
        }}
      >
        <Icon name="back" />
        <span className="visually-hidden">Previous page</span>
      </button>
      <button
        type="button"
        className="iconic is-next"
        disabled={upTo === total}
        onClick={() => {
          onPage(page + 1);
        }}
      >
        <Icon name="back" />
        <span className="visually-hidden">Next page</span>
      </button>
    </nav>
  );
}

function Counts({ queue }: { queue: SupportIncomingQueue }) {
  const pressing = queue.oldestSince === null ? undefined : 'is-pressing';

  return (
    <dl className="support-tiles">
      <div className={pressing}>
        <dt>Unrouted</dt>
        <dd>{queue.unrouted}</dd>
      </div>
      <div className={pressing}>
        <dt>Oldest waiting</dt>
        <dd>{queue.oldestSince === null ? '–' : waitInWords(queue.oldestSince)}</dd>
      </div>
      <div>
        <dt>Returned</dt>
        <dd>{queue.returned}</dd>
      </div>
      <div>
        <dt>Escalation requests</dt>
        <dd>{queue.escalations}</dd>
      </div>
    </dl>
  );
}

/** The one chosen, in full (SUP 10). */
function OpenRequest({
  request,
  chat,
  isOldest,
  notice,
  onRouted,
  onChanged,
  onSignedOut,
}: {
  request: SupportIncomingRequest;
  chat: boolean;
  isOldest: boolean;
  /** What went wrong reading the queue again, if anything did. */
  notice: ReactNode;
  onRouted: (routed: SupportRoutedRequest) => void;
  /** It changed since the queue was read, but still waits: the queue is read again. */
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  /* What somebody else did to it first (SUP 22), and how it stands now where it no longer waits. */
  const [changed, setChanged] = useState<string | undefined>(undefined);
  const [now, setNow] = useState<SupportRequestPage | undefined>(undefined);

  const seeAgain = (what: string) => {
    setChanged(what);

    supportRequestPage(request.number)
      .then((found) => {
        if (found.status === 'NEW') {
          onChanged();
        } else {
          setNow(found);
        }
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
        }
        /* Otherwise what they were told still stands, and going back reads the queue again. */
      });
  };

  return (
    <>
      <a className="support-back" href={INCOMING}>
        <span aria-hidden="true">←</span> Incoming
      </a>

      <div className="support-request-page-head">
        <div>
          <p className="support-number">{request.number}</p>
          <h1 className="support-title">{request.title}</h1>
        </div>
        <StatusBadge status={now?.status ?? 'NEW'} forStaff />
      </div>

      {notice}
      {changed === undefined ? null : (
        <Notice problem={{ what: changed, field: undefined, worthRetrying: false }} />
      )}

      <dl className="support-tiles">
        <div>
          <dt>Requester</dt>
          <dd>{request.requester}</dd>
        </div>
        {request.department === null ? null : (
          <div>
            <dt>Department</dt>
            <dd>{request.department}</dd>
          </div>
        )}
        <div>
          <dt>Type</dt>
          <dd>{request.requestType}</dd>
        </div>
        <div>
          <dt>
            {request.priorityConfirmed || now !== undefined ? 'Priority' : 'Suggested priority'}
          </dt>
          <dd>{(now ?? request).priority ?? 'Not suggested'}</dd>
        </div>
        {now !== undefined ? null : (
          <div className={isOldest ? 'is-pressing' : undefined}>
            <dt>Waiting</dt>
            <dd>{waitInWords(request.waitingSince)}</dd>
          </div>
        )}
      </dl>

      {request.returned === null || now !== undefined ? null : (
        <p className="support-returned">
          <strong>Returned by {request.returned.by}</strong> {request.returned.reason}
        </p>
      )}

      <section className="support-asked" aria-labelledby="support-asked">
        <h2 id="support-asked">What's happening</h2>
        <p className="support-bubble-text">{request.description}</p>
        <SentFiles files={request.files} />
      </section>

      {now !== undefined ? null : (
        <RouteToAgent
          request={request}
          onRouted={onRouted}
          onChanged={seeAgain}
          onSignedOut={onSignedOut}
        />
      )}

      <ChatBelow
        number={request.number}
        open={chat}
        details={incomingAddress(request.number)}
        unread={request.unread}
        onSignedOut={onSignedOut}
      />
    </>
  );
}

/** One request waiting: the whole row opens it. */
function IncomingRow({
  request,
  isOldest,
  onOpen,
}: {
  request: SupportIncomingRequest;
  isOldest: boolean;
  onOpen: () => void;
}) {
  const { returned } = request;

  return (
    <li>
      <a
        className={`support-request${returned === null ? '' : ' is-returned'}`}
        href={incomingAddress(request.number)}
        onClick={onOpen}
      >
        <span className="support-request-head">
          <span className="support-request-text">
            <span className="support-number">{request.number}</span>
            <span className="support-request-title">{request.title}</span>
            <span className="support-request-when">
              {request.requester} · {request.requestType}
            </span>
          </span>

          <span className="support-request-tags">
            <span className="support-facet">
              <span className="visually-hidden">Priority: </span>
              {request.priority ?? 'Not suggested'}
            </span>
            {request.department === null ? null : (
              <span className="support-facet">{request.department}</span>
            )}
            {returned === null ? null : (
              <span className="support-facet is-returned">
                Returned by {returned.by.split(' ')[0]} · {returned.reason}
              </span>
            )}
            <span className={`support-wait${isOldest ? ' is-pressing' : ''}`}>
              <span className="visually-hidden">Waiting </span>
              {waitInWords(request.waitingSince)}
            </span>
          </span>
        </span>
      </a>
    </li>
  );
}

const INCOMING = '#/support/incoming';

/** Where a request in the queue opens, with its chat at `/chat` under that. */
function incomingAddress(number: string): string {
  return `${INCOMING}/${number}`;
}

/** How long something has waited, as the mockup says it: "25m", "1h 05m", and past a day "3d 4h". */
function waitInWords(iso: string): string {
  /* A clock here behind the server's has it waiting less than no time. */
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  const hours = Math.floor(minutes / 60);

  if (minutes < 1) {
    return '<1m';
  }
  if (hours < 1) {
    return `${String(minutes)}m`;
  }

  return hours < 24
    ? `${String(hours)}h ${String(minutes % 60).padStart(2, '0')}m`
    : `${String(Math.floor(hours / 24))}d ${String(hours % 24)}h`;
}
