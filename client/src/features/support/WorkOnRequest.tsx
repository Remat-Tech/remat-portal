import { useCallback, useEffect, useId, useState } from 'react';
import {
  isNotSignedIn,
  isSupportRequestChanged,
  moveSupportRequest,
  SUPPORT_MESSAGE_LENGTH,
  type SupportRequestPage,
  type SupportStatus,
  type SupportStatusChange,
  supportRequestHistory,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { InfoTip } from '../clients/ui';
import { momentInWords } from './RequestPage';
import { staffName } from './status';

/** Where the workspace can still move a request; a Resolved or Closed one shows no buttons. */
const WORKING: readonly SupportStatus[] = [
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_ON_EMPLOYEE',
  'ON_HOLD',
];

/**
 * The agent's buttons on an open request, as the user's Agent Console mockup draws them: Start
 * work, or Resume work where it is waiting or on hold, and Ask the employee, which opens its own
 * panel. Put on hold and Resolve come with #332 and #333 (the user, 22 December 2026). #328, SRS
 * section 5.
 */
export function WorkButtons({
  request,
  onMoved,
  onChanged,
  onSignedOut,
}: {
  request: SupportRequestPage;
  /** It moved: the request as it now stands. */
  onMoved: (now: SupportRequestPage) => void;
  /** Somebody else changed it first, so it is to be read again. */
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const id = useId();
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);

  if (!WORKING.includes(request.status)) {
    return null;
  }

  const resuming = request.status === 'WAITING_ON_EMPLOYEE' || request.status === 'ON_HOLD';
  const mayStart = request.status === 'ASSIGNED' || resuming;
  const mayAsk = request.status === 'IN_PROGRESS';

  /** What went wrong with a move, said the same way from the button and from the panel. */
  const refused = (refusal: unknown) => {
    if (isNotSignedIn(refusal)) {
      onSignedOut();
      return;
    }
    setProblem(problemFrom(refusal));
    if (isSupportRequestChanged(refusal)) {
      setAsking(false);
      onChanged();
    }
  };

  const start = () => {
    setMoving(true);
    setProblem(undefined);

    moveSupportRequest(request.number, { toStatus: 'IN_PROGRESS', version: request.version })
      .then(onMoved)
      .catch(refused)
      .finally(() => {
        setMoving(false);
      });
  };

  return (
    <>
      <div className="support-actions support-work">
        <button
          type="button"
          className={`support-button${mayStart ? ' is-ink' : ''}`}
          disabled={!mayStart || moving}
          onClick={start}
        >
          {moving
            ? resuming
              ? 'Resuming…'
              : 'Starting…'
            : resuming
              ? 'Resume work'
              : 'Start work'}
        </button>
        <button
          type="button"
          className={`support-button${asking ? ' is-ink' : ''}`}
          disabled={!mayAsk || moving}
          aria-expanded={asking}
          aria-controls={id}
          onClick={() => {
            setAsking(!asking);
            setProblem(undefined);
          }}
        >
          Ask the employee
        </button>
      </div>

      {problem === undefined || asking ? null : (
        <div className="support-work-problem">
          <Notice problem={problem} />
        </div>
      )}

      {asking && mayAsk ? (
        <section id={id} className="support-route" aria-labelledby={`${id}-title`}>
          <h2 id={`${id}-title`}>Ask {request.requester} for something</h2>
          <AskPanel
            request={request}
            problem={problem}
            onSent={(now) => {
              setAsking(false);
              onMoved(now);
            }}
            onRefused={refused}
            onCancel={() => {
              setAsking(false);
              setProblem(undefined);
            }}
          />
        </section>
      ) : null}
    </>
  );
}

/** What they need from the employee: sent with the move to Waiting on Employee, or not at all. */
function AskPanel({
  request,
  problem,
  onSent,
  onRefused,
  onCancel,
}: {
  request: SupportRequestPage;
  problem: Problem | undefined;
  onSent: (now: SupportRequestPage) => void;
  onRefused: (refusal: unknown) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);

  const send = () => {
    /* The server's own words (status.ts), said before anything is sent. */
    if (message.trim() === '') {
      setError('Write what you need from them.');
      return;
    }
    setError(undefined);
    setSending(true);

    moveSupportRequest(request.number, {
      toStatus: 'WAITING_ON_EMPLOYEE',
      message,
      version: request.version,
    })
      .then(onSent)
      .catch((refusal: unknown) => {
        const refused = problemFrom(refusal);
        if (refused.field === 'message') {
          setError(refused.what);
        } else {
          onRefused(refusal);
        }
      })
      .finally(() => {
        setSending(false);
      });
  };

  return (
    <form
      className="support-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) {
          send();
        }
      }}
    >
      <div className={`support-form-field${error === undefined ? '' : ' has-error'}`}>
        <div className="support-label-row">
          <label className="support-field-label" htmlFor={`${id}-message`}>
            What do you need from them?
          </label>
          <InfoTip
            about="the message"
            id={`${id}-message-about`}
            text="It goes to them in the chat as a public reply, and the request waits on them until you resume work."
          />
        </div>
        <textarea
          id={`${id}-message`}
          className="support-input"
          rows={3}
          required
          value={message}
          maxLength={SUPPORT_MESSAGE_LENGTH}
          readOnly={sending}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? `${id}-message-about` : `${id}-message-error`}
          onChange={(event) => {
            setMessage(event.target.value);
            setError(undefined);
          }}
        />
        {error === undefined ? null : (
          <p id={`${id}-message-error`} className="support-field-error" role="alert">
            {error}
          </p>
        )}
      </div>

      {problem === undefined ? null : <Notice problem={problem} />}

      <div className="support-actions">
        <button type="submit" className="support-button is-go" disabled={sending}>
          {sending ? 'Sending…' : 'Send and wait'}
        </button>
        <button type="button" className="support-button" disabled={sending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * The request's history, every move, who made it and when (SUP 21): a card under the Chat card
 * that opens in place, as that does (the user, 22 December 2026). #328.
 */
export function HistoryBelow({
  number,
  version,
  onSignedOut,
}: {
  number: string;
  /** Read again as this changes, while it is open. */
  version: number;
  onSignedOut: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<SupportStatusChange[] | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);

    supportRequestHistory(number)
      .then((found) => {
        setChanges(found);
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

  useEffect(() => {
    if (open) {
      load();
    }
  }, [open, version, load]);

  return (
    <div className="support-history-below">
      <button
        type="button"
        className="support-chat-link support-history-link"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="support-chat-link-name">History</span>
        <span className="support-chat-link-arrow" aria-hidden="true">
          ›
        </span>
      </button>

      {open ? (
        <div id={id}>
          {problem === undefined ? null : (
            <Notice problem={problem} retrying={loading} onRetry={load} />
          )}
          {changes === undefined ? (
            problem === undefined ? (
              <div className="skeleton support-request-skeleton" aria-hidden="true" />
            ) : null
          ) : (
            <ol className="support-history">
              {changes.map((one, at) => (
                <li key={at}>
                  <p className="support-history-move">
                    {one.from === null
                      ? `Raised as ${staffName(one.to)}`
                      : `${staffName(one.from)} → ${staffName(one.to)}`}
                  </p>
                  <p className="support-history-who">
                    {whoInWords(one)} · <time dateTime={one.at}>{momentInWords(one.at)}</time>
                  </p>
                  {one.note === null ? null : <p className="support-history-note">{one.note}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** "Kofi Mensah, as agent"; the system where nobody did. */
function whoInWords({ by, as }: SupportStatusChange): string {
  if (by === null || as === 'SYSTEM') {
    return 'The system';
  }

  return as === 'EMPLOYEE' ? by : `${by}, as ${as === 'AGENT' ? 'agent' : 'admin'}`;
}
