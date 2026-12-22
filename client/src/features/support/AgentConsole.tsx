import { useCallback, useEffect, useState } from 'react';
import {
  isNotSignedIn,
  type SupportQueuedRequest,
  supportMyQueue,
  type SupportRequestPage,
  supportRequestPage,
  type SupportStatus,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { Asked, ChatBelow } from './RequestPage';
import { StatusBadge, staffName } from './status';
import { HistoryBelow, WorkButtons } from './WorkOnRequest';

const QUEUE = '#/support/queue';

/** Where a request in the queue opens, with its chat at `/chat` under that. */
function queueAddress(number: string): string {
  return `${QUEUE}/${number}`;
}

/**
 * The Agent Console: the requests routed to this agent, and the one open beside them, as the
 * user's mockup draws it (the user, 22 December 2026). #327, TDD 7 (My queue).
 *
 * The open one is at `#/support/queue/<number>`, with its chat at `/chat` under that. On a phone it
 * takes the list's place, with the way back. Its buttons and its history are #328's.
 */
export function AgentConsole({
  number,
  chat,
  onSignedOut,
}: {
  number: string | undefined;
  chat: boolean;
  onSignedOut: () => void;
}) {
  const [requests, setRequests] = useState<SupportQueuedRequest[] | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [showing, setShowing] = useState<Showing>('action');

  const load = useCallback(() => {
    setLoading(true);

    supportMyQueue()
      .then((found) => {
        setRequests(found.requests);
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

  /* Again on each screen, so a reply read, or a request routed meanwhile, shows. */
  useEffect(load, [load, number, chat]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [number]);

  const open = requests?.find((one) => one.number === number);

  return (
    <div className={`support-agent-console${number === undefined ? '' : ' has-open'}`}>
      <section className="support-panel support-queue" aria-labelledby="support-queue-title">
        <h1 id="support-queue-title" className="support-title">
          My queue
        </h1>

        {problem === undefined ? null : (
          <Notice problem={problem} retrying={loading} onRetry={load} />
        )}

        {requests === undefined ? (
          loading ? (
            <div className="skeleton support-request-skeleton" aria-hidden="true" />
          ) : null
        ) : (
          <Queue
            requests={requests}
            showing={showing}
            onShow={setShowing}
            number={number}
            loading={loading}
          />
        )}
      </section>

      {number === undefined ? (
        <section className="support-panel support-queue-none" aria-label="No request open">
          <p className="support-soft">Choose a request to open it here.</p>
        </section>
      ) : (
        <OpenRequest
          key={number}
          number={number}
          chat={chat}
          unread={open?.unread ?? 0}
          onMoved={load}
          onSignedOut={onSignedOut}
        />
      )}
    </div>
  );
}

/** Needs action, all of them, or those at one status. */
type Showing = 'action' | 'all' | SupportStatus;

/** The order the status pills come in: the way a request moves. */
const STATUSES: SupportStatus[] = [
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
  'RESOLVED',
];

function Queue({
  requests,
  showing,
  onShow,
  number,
  loading,
}: {
  requests: SupportQueuedRequest[];
  showing: Showing;
  onShow: (showing: Showing) => void;
  number: string | undefined;
  loading: boolean;
}) {
  /* A pill for each status there is a request at, with how many (the user, 22 December 2026). */
  const present = STATUSES.map(
    (status) => [status, requests.filter((one) => one.status === status).length] as const,
  ).filter(([, count]) => count > 0);
  /* One whose last request has moved on goes back to them all. */
  const chosen =
    showing === 'action' || present.some(([status]) => status === showing) ? showing : 'all';
  /* The one open stays, so reading it does not take it from under them. */
  const shown = requests.filter(
    (one) =>
      one.number === number ||
      (chosen === 'action' ? one.needsAction : chosen === 'all' || one.status === chosen),
  );

  const pills: [Showing, string][] = [
    ['action', 'Needs action'],
    ['all', `All · ${String(requests.length)}`],
    ...present.map(([status, count]): [Showing, string] => [
      status,
      `${staffName(status)} · ${String(count)}`,
    ]),
  ];

  return (
    <>
      {requests.length === 0 ? null : (
        <div className="support-filters support-queue-filters" role="group" aria-label="Show">
          {pills.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="support-filter"
              aria-pressed={chosen === value}
              onClick={() => {
                onShow(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <p className="support-empty">
          {requests.length === 0
            ? 'Requests routed to you will show up here.'
            : 'Nothing needs you right now.'}
        </p>
      ) : (
        <ul className="support-queue-list" aria-busy={loading}>
          {shown.map((one) => (
            <Row key={one.number} request={one} isOpen={one.number === number} />
          ))}
        </ul>
      )}
    </>
  );
}

/** One request: the whole card opens it. */
function Row({ request, isOpen }: { request: SupportQueuedRequest; isOpen: boolean }) {
  return (
    <li>
      <a
        className={`support-queue-row${isOpen ? ' is-open' : ''}`}
        href={queueAddress(request.number)}
        aria-current={isOpen ? 'true' : undefined}
      >
        <span className="support-queue-row-top">
          <span className="support-number">{request.number}</span>
          {request.unread === 0 ? null : (
            <span className="support-unread">
              {request.unread}
              <span className="visually-hidden">
                {request.unread === 1 ? ' new message' : ' new messages'}
              </span>
            </span>
          )}
        </span>
        <span className="support-request-title">{request.title}</span>
        <span
          className={`support-queue-row-state${request.status === 'WAITING_ON_EMPLOYEE' ? ' is-waiting' : ''}`}
        >
          {request.priority} · {staffName(request.status)}
        </span>
      </a>
    </li>
  );
}

/** The request open beside the queue: its details, and its chat at their foot. */
function OpenRequest({
  number,
  chat,
  unread,
  onMoved,
  onSignedOut,
}: {
  number: string;
  chat: boolean;
  /** As the queue counts it, until the chat has been read here. */
  unread: number;
  /** It moved on, so the queue is read again. */
  onMoved: () => void;
  onSignedOut: () => void;
}) {
  const [request, setRequest] = useState<SupportRequestPage | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);

    supportRequestPage(number)
      .then((found) => {
        setRequest(found);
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
  }, [number, onSignedOut]);

  useEffect(load, [load]);

  return (
    <section className="support-panel support-queue-open" aria-labelledby="support-open-title">
      <a className="support-back support-queue-back" href={QUEUE}>
        <span aria-hidden="true">←</span> My queue
      </a>

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      {request === undefined ? (
        problem === undefined ? (
          <div className="skeleton support-request-page-skeleton" aria-hidden="true" />
        ) : null
      ) : (
        <>
          <div className="support-request-page-head">
            <div>
              <p className="support-number">{request.number}</p>
              <h2 id="support-open-title" className="support-title">
                {request.title}
              </h2>
            </div>
            <StatusBadge status={request.status} forStaff />
          </div>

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
            {request.priority === null ? null : (
              <div>
                <dt>Priority</dt>
                <dd>{request.priority}</dd>
              </div>
            )}
            <div>
              <dt>Age</dt>
              <dd>{ageInWords(request.createdAt)}</dd>
            </div>
          </dl>

          <WorkButtons
            request={request}
            onMoved={(now) => {
              setRequest(now);
              onMoved();
            }}
            onChanged={() => {
              load();
              onMoved();
            }}
            onSignedOut={onSignedOut}
          />
          <Asked request={request} />
          <ChatBelow
            number={request.number}
            open={chat}
            details={queueAddress(request.number)}
            unread={unread}
            version={request.version}
            onSignedOut={onSignedOut}
          />
          <HistoryBelow
            number={request.number}
            version={request.version}
            onSignedOut={onSignedOut}
          />
        </>
      )}
    </section>
  );
}

/** How long since it was raised, as the mockup says it: "25m", "3h", "1 day", "4 days". */
export function ageInWords(iso: string, now = Date.now()): string {
  /* A clock here behind the server's has it younger than nothing. */
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

  if (Number.isNaN(minutes)) {
    return iso;
  }
  if (minutes < 60) {
    return `${String(minutes)}m`;
  }
  if (minutes < 24 * 60) {
    return `${String(Math.floor(minutes / 60))}h`;
  }

  const days = Math.floor(minutes / (24 * 60));

  return days === 1 ? '1 day' : `${String(days)} days`;
}
