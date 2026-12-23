import { type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import {
  isNotSignedIn,
  type SupportAllChoices,
  type SupportAllFilters,
  type SupportAllRequests,
  supportAllRequests,
  type SupportListedRequest,
  type SupportRequestPage,
  supportRequestPage,
  type SupportRoutedRequest,
  type SupportStatus,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { ageInWords } from './AgentConsole';
import { PAGE_SIZE, Pager } from './Incoming';
import { Asked, ChatBelow, momentInWords } from './RequestPage';
import { RouteToAgent } from './RouteToAgent';
import { StatusBadge, staffName } from './status';
import { HistoryBelow, WorkButtons } from './WorkOnRequest';

const ALL = '#/support/all';

/** Where a request in the list opens, with its chat at `/chat` under that. */
function allAddress(number: string): string {
  return `${ALL}/${number}`;
}

const NO_FILTERS: SupportAllFilters = {
  q: '',
  status: '',
  agent: '',
  department: '',
  type: '',
  priority: '',
  from: '',
  to: '',
};

/** How long typing in the search waits before it asks, so each key does not. */
const SEARCH_PAUSE_MS = 300;

/** All requests as the console holds it: what it is narrowed to outlasts a request opened. */
export interface AllState {
  found: SupportAllRequests | undefined;
  problem: Problem | undefined;
  loading: boolean;
  load: () => void;
  filters: SupportAllFilters;
  setFilters: (filters: SupportAllFilters) => void;
  /** From 0. */
  page: number;
  setPage: (page: number) => void;
  /** The one just routed from here, which the list says until they go on to something else. */
  routed: SupportRoutedRequest | undefined;
  setRouted: (routed: SupportRoutedRequest | undefined) => void;
}

/**
 * Reads All requests while the list is in view, again as its filters or page change, and each time
 * the list comes back into view. #329.
 */
export function useAllRequests(showing: boolean, onSignedOut: () => void): AllState {
  const [found, setFound] = useState<SupportAllRequests | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState(NO_FILTERS);
  /* The search as it is asked for, a moment after the typing stops. */
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [routed, setRouted] = useState<SupportRoutedRequest | undefined>(undefined);

  useEffect(() => {
    const later = window.setTimeout(() => {
      setSearch(filters.q);
    }, SEARCH_PAUSE_MS);

    return () => {
      window.clearTimeout(later);
    };
  }, [filters.q]);

  const load = useCallback(() => {
    if (!showing) {
      return;
    }
    setLoading(true);

    supportAllRequests({ ...filters, q: search }, page + 1)
      .then((now) => {
        /* Past the last page, once fewer match: the last there is. */
        if (now.requests.length === 0 && now.total > 0) {
          setPage(Math.ceil(now.total / now.pageSize) - 1);
          return;
        }
        setFound(now);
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
    /* The search is asked for as `search`, once typing stops, never as `filters.q`. */
  }, [
    showing,
    search,
    page,
    filters.status,
    filters.agent,
    filters.department,
    filters.type,
    filters.priority,
    filters.from,
    filters.to,
    onSignedOut,
  ]);

  useEffect(load, [load]);

  return {
    found,
    problem,
    loading,
    load,
    filters,
    setFilters: (now) => {
      setFilters(now);
      /* A new question starts from its first page. */
      setPage(0);
    },
    page,
    setPage,
    routed,
    setRouted,
  };
}

/**
 * All requests: every request in every status, newest first, with a search and filters, for an
 * admin's oversight. #329, SRS 13.2.
 *
 * The search is always there; the filters open in a panel under the Filters button, which says how
 * many are set. One chosen opens on its own screen at `#/support/all/<number>`, as in Incoming,
 * with its buttons, its chat and its history (the user, 23 December 2026).
 */
export function AllRequests({
  all,
  number,
  chat,
  onSignedOut,
}: {
  all: AllState;
  number: string | undefined;
  chat: boolean;
  onSignedOut: () => void;
}) {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [number, all.page]);

  if (number !== undefined) {
    return (
      <OpenRequest
        key={number}
        number={number}
        chat={chat}
        onRouted={(now) => {
          all.setRouted(now);
          window.location.replace(ALL);
        }}
        onSignedOut={onSignedOut}
      />
    );
  }

  return <List all={all} />;
}

function List({
  all: { found, problem, loading, load, filters, setFilters, page, setPage, routed, setRouted },
}: {
  all: AllState;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const set = filtersSet(filters);

  return (
    <>
      <h1 className="support-title">All requests</h1>

      {routed === undefined ? null : (
        <p className="support-routed" role="status">
          {routed.number} routed to {routed.agent}.
        </p>
      )}

      <div className="support-mine-tools support-all-tools">
        {/* A search box has no heading to put a hint beside, so it keeps its placeholder. */}
        <input
          className="support-input support-search"
          type="search"
          aria-label="Search all requests"
          placeholder="Search by number, keyword or requester"
          value={filters.q}
          maxLength={200}
          onChange={(event) => {
            setFilters({ ...filters, q: event.target.value });
          }}
        />
        <button
          type="button"
          className={`support-filter${set === 0 ? '' : ' is-set'}`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Filters{set === 0 ? '' : ` · ${String(set)}`}
        </button>
      </div>

      {open && found !== undefined ? (
        <Filters
          id={id}
          filters={filters}
          choices={found.choices}
          onChange={(now) => {
            setFilters(now);
            setRouted(undefined);
          }}
        />
      ) : null}

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      {found === undefined ? (
        loading ? (
          <div className="skeleton support-incoming-skeleton" aria-hidden="true" />
        ) : null
      ) : found.requests.length === 0 ? (
        <p className="support-empty">
          {set === 0 && filters.q.trim() === ''
            ? 'Requests will show up here once somebody raises one.'
            : 'No request matches that.'}
        </p>
      ) : (
        <>
          <ul className="support-requests support-incoming-list" aria-busy={loading}>
            {found.requests.map((one) => (
              <Row
                key={one.number}
                request={one}
                onOpen={() => {
                  setRouted(undefined);
                }}
              />
            ))}
          </ul>
          {found.total <= PAGE_SIZE ? null : (
            <Pager page={page} total={found.total} onPage={setPage} />
          )}
        </>
      )}
    </>
  );
}

/** How many of the six are set; the two ends of the date range are one. */
function filtersSet(filters: SupportAllFilters): number {
  return [
    filters.status,
    filters.agent,
    filters.department,
    filters.type,
    filters.priority,
    filters.from + filters.to,
  ].filter((one) => one !== '').length;
}

const STATUSES: SupportStatus[] = [
  'NEW',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
];

/** Status, agent, department, type, priority and the days raised between. */
function Filters({
  id,
  filters,
  choices,
  onChange,
}: {
  id: string;
  filters: SupportAllFilters;
  choices: SupportAllChoices;
  onChange: (filters: SupportAllFilters) => void;
}) {
  const field = (name: keyof SupportAllFilters) => ({
    id: `${id}-${name}`,
    className: 'support-input',
    value: filters[name],
    onChange: (event: { target: { value: string } }) => {
      onChange({ ...filters, [name]: event.target.value });
    },
  });

  return (
    <section id={id} className="support-route support-all-filters" aria-label="Filters">
      <div className="support-all-fields">
        <Labelled id={`${id}-status`} label="Status">
          <select {...field('status')}>
            <option value="">Any</option>
            {STATUSES.map((one) => (
              <option key={one} value={one}>
                {staffName(one)}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled id={`${id}-agent`} label="Agent">
          <select {...field('agent')}>
            <option value="">Anyone</option>
            <option value="none">Not routed yet</option>
            {choices.agents.map((one) => (
              <option key={one.employeeId} value={one.employeeId}>
                {one.name}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled id={`${id}-department`} label="Department">
          <select {...field('department')}>
            <option value="">Any</option>
            {choices.departments.map((one) => (
              <option key={one} value={one}>
                {one}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled id={`${id}-type`} label="Type">
          <select {...field('type')}>
            <option value="">Any</option>
            {choices.types.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled id={`${id}-priority`} label="Priority">
          <select {...field('priority')}>
            <option value="">Any</option>
            {choices.priorities.map((one) => (
              <option key={one.code} value={one.code}>
                {one.label}
              </option>
            ))}
          </select>
        </Labelled>
        <Labelled id={`${id}-from`} label="Raised from">
          <input type="date" max={filters.to === '' ? undefined : filters.to} {...field('from')} />
        </Labelled>
        <Labelled id={`${id}-to`} label="Raised to">
          <input
            type="date"
            min={filters.from === '' ? undefined : filters.from}
            {...field('to')}
          />
        </Labelled>
      </div>

      {filtersSet(filters) === 0 ? null : (
        <div className="support-actions">
          <button
            type="button"
            className="support-button"
            onClick={() => {
              onChange({ ...NO_FILTERS, q: filters.q });
            }}
          >
            Clear filters
          </button>
        </div>
      )}
    </section>
  );
}

function Labelled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="support-form-field">
      <label className="support-field-label" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

/** One request: the whole row opens it. */
function Row({ request, onOpen }: { request: SupportListedRequest; onOpen: () => void }) {
  return (
    <li>
      <a className="support-request" href={allAddress(request.number)} onClick={onOpen}>
        <span className="support-request-head">
          <span className="support-request-text">
            <span className="support-number">{request.number}</span>
            <span className="support-request-title">{request.title}</span>
            <span className="support-request-when">
              {request.requester} · {request.requestType} · {momentInWords(request.createdAt)}
            </span>
          </span>

          <span className="support-request-tags">
            <StatusBadge status={request.status} forStaff />
            <span className="support-facet">
              <span className="visually-hidden">Priority: </span>
              {request.priority ?? 'No priority'}
            </span>
            <span className="support-facet">
              {request.agent === null ? 'Not routed' : request.agent}
            </span>
            {request.waitingTooLong ? (
              <span className="support-facet is-returned">Waiting too long</span>
            ) : null}
            {request.onHoldReason === null ? null : (
              <span className="support-facet is-returned">On hold · {request.onHoldReason}</span>
            )}
            {request.reopened === 0 ? null : (
              <span className="support-facet is-returned">
                {request.reopened === 1 ? 'Reopened' : `Reopened ×${String(request.reopened)}`}
              </span>
            )}
          </span>
        </span>
      </a>
    </li>
  );
}

/**
 * One request, on its own screen: its details, Route to agent where it is New, its status buttons
 * where it has an agent, its chat and its history. An admin's own request is read as its requester
 * reads it, so it has neither the buttons nor the history.
 */
function OpenRequest({
  number,
  chat,
  onRouted,
  onSignedOut,
}: {
  number: string;
  chat: boolean;
  onRouted: (routed: SupportRoutedRequest) => void;
  onSignedOut: () => void;
}) {
  const [request, setRequest] = useState<SupportRequestPage | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  /* What somebody else did to it first, as routing says it (SUP 22). */
  const [changed, setChanged] = useState<string | undefined>(undefined);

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

  const isOwn = request?.reading === 'REQUESTER';

  return (
    <>
      <a className="support-back" href={ALL}>
        <span aria-hidden="true">←</span> All requests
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
              <h1 className="support-title">{request.title}</h1>
            </div>
            <StatusBadge status={request.status} forStaff />
          </div>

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
              <dt>Priority</dt>
              <dd>{request.priority ?? 'Not suggested'}</dd>
            </div>
            <div>
              <dt>Agent</dt>
              <dd>{request.agent ?? 'Not routed'}</dd>
            </div>
            <div>
              <dt>Age</dt>
              <dd>{ageInWords(request.createdAt)}</dd>
            </div>
          </dl>

          {request.status === 'NEW' ? (
            <RouteToAgent
              request={request}
              onRouted={onRouted}
              onChanged={(what) => {
                setChanged(what);
                load();
              }}
              onSignedOut={onSignedOut}
            />
          ) : isOwn ? null : (
            <WorkButtons
              request={request}
              onMoved={(now) => {
                setChanged(undefined);
                setRequest(now);
              }}
              onChanged={load}
              onSignedOut={onSignedOut}
            />
          )}

          <Asked request={request} />
          <ChatBelow
            number={request.number}
            open={chat}
            details={allAddress(request.number)}
            unread={0}
            version={request.version}
            onSignedOut={onSignedOut}
          />
          {isOwn ? null : (
            <HistoryBelow
              number={request.number}
              version={request.version}
              onSignedOut={onSignedOut}
            />
          )}
        </>
      )}
    </>
  );
}
