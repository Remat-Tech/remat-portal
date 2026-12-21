import { useCallback, useEffect, useId, useState } from 'react';
import {
  isNotSignedIn,
  isSupportRequestClosed,
  markSupportRequestRead,
  SUPPORT_MESSAGE_LENGTH,
  type SupportRequestPage,
  supportRequestPage,
  writeOnSupportRequest,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { dayInWords } from './MyRequests';
import { StatusBadge } from './status';

/**
 * One request and its whole conversation, at `#/support/requests/<number>`: for its requester, the
 * agent it is assigned to, and an admin. #322, SRS SUP 37 to SUP 42, drawn as the conversation in
 * the user's Agent Console mockup.
 *
 * For anybody else the server answers not found, as for a number that is nobody's (SUP 65).
 */
export function RequestPage({ number, onSignedOut }: { number: string; onSignedOut: () => void }) {
  const [request, setRequest] = useState<SupportRequestPage | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  /* Kept here rather than in the reply box, so it outlasts the box when the request closes. */
  const [draft, setDraft] = useState('');
  /* Whether what they are writing is an internal note (#323). A public reply when the page opens;
     after a note it stays a note, so that a second one typed straight after never goes to the
     requester by accident (the user, 21 December 2026). */
  const [asNote, setAsNote] = useState(false);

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

  /* Read as far as the last message drawn. What was new stays marked until the next load; if this
     does not arrive, it is only marked new once more. */
  const last = request?.messages.at(-1)?.id;
  useEffect(() => {
    if (last !== undefined) {
      markSupportRequestRead(number, last).catch(() => undefined);
    }
  }, [number, last]);

  if (request === undefined) {
    return problem !== undefined ? (
      <Notice problem={problem} retrying={loading} onRetry={load} />
    ) : (
      <div className="skeleton support-request-page-skeleton" aria-hidden="true" />
    );
  }

  const isRequester = request.reading === 'REQUESTER';

  return (
    <section className="support-panel support-request-page" aria-labelledby="support-request-title">
      <a className="support-back" href={isRequester ? '#/support/mine' : '#/support'}>
        <span aria-hidden="true">←</span> {isRequester ? 'My requests' : 'Support'}
      </a>

      <div className="support-request-page-head">
        <div>
          <p className="support-number">{request.number}</p>
          <h1 id="support-request-title" className="support-title">
            {request.title}
          </h1>
        </div>
        <StatusBadge status={request.status} forStaff={!isRequester} />
      </div>

      <dl className="support-tiles">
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
          <dt>Created</dt>
          <dd>{capitalised(dayInWords(request.createdAt))}</dd>
        </div>
      </dl>

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      <Conversation request={request} />

      {request.status === 'CLOSED' ? (
        <Closed isRequester={isRequester} unsent={draft} asNote={asNote} />
      ) : (
        <ReplyBox
          number={request.number}
          draft={draft}
          onDraft={setDraft}
          mayNote={!isRequester}
          asNote={asNote}
          onAsNote={setAsNote}
          onSent={(now) => {
            setDraft('');
            setRequest(now);
            setProblem(undefined);
          }}
          onClosed={load}
          onSignedOut={onSignedOut}
        />
      )}
    </section>
  );
}

/** What was asked, then every message after it, in time order (SUP 37). */
function Conversation({ request }: { request: SupportRequestPage }) {
  return (
    <ol className="support-conversation" aria-label="Conversation">
      <Bubble
        author={request.requester}
        mine={request.reading === 'REQUESTER'}
        internal={false}
        body={request.description}
        at={request.createdAt}
        isNew={false}
      />
      {request.messages.map((one) => (
        <Bubble key={one.id} {...one} />
      ))}
    </ol>
  );
}

/**
 * One message: the reader's own on the right, everybody else's on the left. An internal note is on
 * the left whoever wrote it, headed "Internal note · Kofi", as the mockup draws it (#323).
 */
function Bubble({
  author,
  mine,
  internal,
  body,
  at,
  isNew,
}: {
  author: string;
  mine: boolean;
  internal: boolean;
  body: string;
  at: string;
  isNew: boolean;
}) {
  const kind = internal ? ' is-note' : mine ? ' is-mine' : '';

  return (
    <li className={`support-bubble${kind}${isNew ? ' is-new' : ''}`}>
      <p className="support-bubble-who">
        {internal ? `Internal note · ${author}` : mine ? 'You' : author}
        {isNew ? <span className="support-bubble-new"> · new</span> : null}
      </p>
      <p className="support-bubble-text">{body}</p>
      <time className="support-bubble-when" dateTime={at}>
        {momentInWords(at)}
      </time>
    </li>
  );
}

/**
 * Writing back. Text only until files can be sent (#324; the user, 21 December 2026).
 *
 * An agent or an admin chooses between a public reply and an internal note. While it is a note the
 * box is drawn as the notes are, and its button says so, so the two are hard to mix up (#323; the
 * user, 21 December 2026).
 */
function ReplyBox({
  number,
  draft,
  onDraft,
  mayNote,
  asNote,
  onAsNote,
  onSent,
  onClosed,
  onSignedOut,
}: {
  number: string;
  draft: string;
  onDraft: (text: string) => void;
  /** Whether they are offered the choice: an agent or an admin, never the requester. */
  mayNote: boolean;
  asNote: boolean;
  onAsNote: (asNote: boolean) => void;
  /** The request as it now stands, the message included. */
  onSent: (now: SupportRequestPage) => void;
  /** It was closed meanwhile: the page is read again, and shows it so. */
  onClosed: () => void;
  onSignedOut: () => void;
}) {
  const id = useId();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);

  const send = () => {
    setProblem(undefined);
    /* The server's own words (request.ts), said before anything is sent. */
    if (draft.trim() === '') {
      setError(asNote ? 'Write a note before you add it.' : 'Write a reply before you send it.');
      return;
    }

    setError(undefined);
    setSending(true);

    writeOnSupportRequest(number, draft, asNote ? 'INTERNAL' : 'PUBLIC')
      .then(onSent)
      .catch((refusal: unknown) => {
        if (isNotSignedIn(refusal)) {
          onSignedOut();
          return;
        }
        if (isSupportRequestClosed(refusal)) {
          onClosed();
          return;
        }
        const refused = problemFrom(refusal);
        if (refused.field === 'body') {
          setError(refused.what);
        } else {
          setProblem(refused);
        }
      })
      .finally(() => {
        setSending(false);
      });
  };

  return (
    <form
      className={`support-reply${asNote ? ' is-note' : ''}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) {
          send();
        }
      }}
    >
      {mayNote ? (
        <div className="support-filters" role="group" aria-label="Who will see this">
          {[false, true].map((note) => (
            <button
              key={String(note)}
              type="button"
              className="support-filter"
              aria-pressed={asNote === note}
              disabled={sending}
              onClick={() => {
                onAsNote(note);
                setError(undefined);
              }}
            >
              {note ? 'Internal note' : 'Public reply'}
            </button>
          ))}
        </div>
      ) : null}

      <div className={`support-form-field${error === undefined ? '' : ' has-error'}`}>
        {/* The choice above already says it, where there is one. */}
        <label className={mayNote ? 'visually-hidden' : 'support-field-label'} htmlFor={id}>
          {asNote ? 'Internal note' : 'Reply'}
        </label>
        <textarea
          id={id}
          className="support-input"
          rows={3}
          value={draft}
          maxLength={SUPPORT_MESSAGE_LENGTH}
          readOnly={sending}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={`${id}-under`}
          onChange={(event) => {
            onDraft(event.target.value);
            setError(undefined);
          }}
        />
        <div id={`${id}-under`} className="support-field-under">
          {error === undefined ? null : (
            <p className="support-field-error" role="alert">
              {error}
            </p>
          )}
          <span className="support-soft support-count">
            {draft.length} of {SUPPORT_MESSAGE_LENGTH}
          </span>
        </div>
      </div>

      {problem === undefined ? null : <Notice problem={problem} />}

      <button type="submit" className="support-button is-go" disabled={sending}>
        {asNote ? (sending ? 'Adding…' : 'Add note') : sending ? 'Sending…' : 'Send'}
      </button>
    </form>
  );
}

/**
 * In the reply box's place once a request is Closed, for everybody (the user, 21 December 2026).
 * A message being written as it closed is kept here, to copy.
 */
function Closed({
  isRequester,
  unsent,
  asNote,
}: {
  isRequester: boolean;
  unsent: string;
  asNote: boolean;
}) {
  const id = useId();

  return (
    <div className="support-reply">
      <p className="support-closed" role="status">
        This request is closed.
        {isRequester ? (
          <>
            {' '}
            If you still need help, <a href="#/support/new">make a new request</a>.
          </>
        ) : null}
      </p>

      {unsent.trim() === '' ? null : (
        <div className="support-form-field">
          <label className="support-field-label" htmlFor={id}>
            {asNote ? 'Your note was not added' : 'Your reply was not sent'}
          </label>
          <textarea id={id} className="support-input" rows={3} value={unsent} readOnly />
        </div>
      )}
    </div>
  );
}

/** "Today · 08:40", "21 Nov · 10:02": the day and the time, as the reader's own browser has them. */
function momentInWords(iso: string): string {
  const at = new Date(iso);

  return Number.isNaN(at.getTime())
    ? iso
    : `${capitalised(dayInWords(iso))} · ${at.toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
      })}`;
}

function capitalised(words: string): string {
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}
