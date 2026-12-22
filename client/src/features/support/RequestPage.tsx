import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  isNotSignedIn,
  isSupportRequestClosed,
  markSupportRequestRead,
  SUPPORT_MESSAGE_LENGTH,
  type SupportFile,
  type SupportRequestPage,
  supportRequestPage,
  writeOnSupportRequest,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import {
  AttachButton,
  type ChosenFiles,
  ChosenList,
  FilesError,
  SentFiles,
  useFiles,
} from './Files';
import { chatAddress, dayInWords, requestAddress } from './MyRequests';
import { StatusBadge } from './status';

/**
 * One request, for its requester, the agent it is assigned to, and an admin. #322, SRS SUP 37 to
 * SUP 42. Two screens (the user, 21 December 2026): its details at `#/support/requests/<number>`,
 * and from there its chat at `#/support/requests/<number>/chat`, drawn as the conversation in the
 * user's Agent Console mockup.
 *
 * For anybody else the server answers not found, as for a number that is nobody's (SUP 65).
 */
export function RequestPage({
  number,
  chat,
  onSignedOut,
}: {
  number: string;
  /** Whether its chat is open, rather than its details. */
  chat: boolean;
  onSignedOut: () => void;
}) {
  const held = useRequest(number, chat, onSignedOut);
  const { request, problem, loading, load } = held;

  /* Each of the two screens from its top. */
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [chat]);

  if (request === undefined) {
    return problem !== undefined ? (
      <Notice problem={problem} retrying={loading} onRetry={load} />
    ) : (
      <div className="skeleton support-request-page-skeleton" aria-hidden="true" />
    );
  }

  const isRequester = request.reading === 'REQUESTER';

  if (chat) {
    return (
      <section
        className="support-panel support-request-page"
        aria-labelledby="support-request-title"
      >
        <a className="support-back" href={requestAddress(request.number)}>
          <span aria-hidden="true">←</span> Back to request
        </a>

        <div className="support-request-page-head">
          <div>
            <p className="support-number">{request.number}</p>
            <h1 id="support-request-title" className="support-title">
              <span className="visually-hidden">Chat: </span>
              {request.title}
            </h1>
          </div>
        </div>

        {problem === undefined ? null : (
          <Notice problem={problem} retrying={loading} onRetry={load} />
        )}

        <Chat request={request} held={held} onSignedOut={onSignedOut} />
      </section>
    );
  }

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

      <Asked request={request} />
      <ChatLink href={chatAddress(request.number)} unread={held.unread} />
    </section>
  );
}

/** A request with its chat, as read here, and what is being written on it. */
interface HeldRequest {
  request: SupportRequestPage | undefined;
  problem: Problem | undefined;
  loading: boolean;
  load: () => void;
  /** How many messages are new to them, but for those they have read here. */
  unread: number;
  draft: string;
  setDraft: (text: string) => void;
  files: ChosenFiles;
  asNote: boolean;
  setAsNote: (asNote: boolean) => void;
  /** Their message went: the request as it now stands. */
  sent: (now: SupportRequestPage) => void;
}

/** Reads a request, and marks its chat read while that is open. */
function useRequest(number: string, chat: boolean, onSignedOut: () => void): HeldRequest {
  const [request, setRequest] = useState<SupportRequestPage | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  /* Kept here rather than in the reply box, with its files, so they outlast the box when the request
     closes, and a look back at the details. */
  const [draft, setDraft] = useState('');
  const files = useFiles();
  /* Whether what they are writing is an internal note (#323). A public reply when the page opens;
     after a note it stays a note, so that a second one typed straight after never goes to the
     requester by accident (the user, 21 December 2026). */
  const [asNote, setAsNote] = useState(false);
  /* The last message read here, so the details do not go on calling it new. */
  const [read, setRead] = useState<string | undefined>(undefined);

  /* Read as far as the last message drawn, once the chat is open and never from the details. What
     was new stays marked until the next load; if this does not arrive, it is only marked new once
     more. */
  const markRead = useCallback(
    (shown: SupportRequestPage) => {
      const last = shown.messages.at(-1)?.id;
      if (last !== undefined) {
        setRead(last);
        markSupportRequestRead(number, last).catch(() => undefined);
      }
    },
    [number],
  );

  const load = useCallback(() => {
    setLoading(true);

    supportRequestPage(number)
      .then((found) => {
        setRequest(found);
        setProblem(undefined);
        if (chat) {
          markRead(found);
        }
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
  }, [number, chat, markRead, onSignedOut]);

  /* Again as the chat opens and closes, so each shows what is there now. */
  useEffect(load, [load]);

  /* Everything, where none has been read here. */
  const sinceRead = request?.messages.slice(
    request.messages.findIndex((one) => one.id === read) + 1,
  );

  return {
    request,
    problem,
    loading,
    load,
    unread: sinceRead?.filter((one) => one.isNew).length ?? 0,
    draft,
    setDraft,
    files,
    asNote,
    setAsNote,
    sent: (now) => {
      setDraft('');
      files.clear();
      setRequest(now);
      setProblem(undefined);
      markRead(now);
    },
  };
}

/** The conversation, and the box to write in under it. */
function Chat({
  request,
  held,
  onSignedOut,
}: {
  request: SupportRequestPage;
  held: HeldRequest;
  onSignedOut: () => void;
}) {
  const isRequester = request.reading === 'REQUESTER';

  return (
    <>
      <Conversation messages={request.messages} />

      {request.status === 'CLOSED' ? (
        <Closed isRequester={isRequester} unsent={held.draft} asNote={held.asNote} />
      ) : (
        <ReplyBox
          number={request.number}
          draft={held.draft}
          onDraft={held.setDraft}
          files={held.files}
          mayNote={!isRequester}
          asNote={held.asNote}
          onAsNote={held.setAsNote}
          onSent={held.sent}
          onClosed={held.load}
          onSignedOut={onSignedOut}
        />
      )}
    </>
  );
}

/**
 * The chat at the foot of a request's details, for Incoming (#325): its card opens it there, and
 * closes it again (the user, 21 December 2026). What is half written outlasts the closing.
 */
export function ChatBelow({
  number,
  open,
  details,
  unread,
  version,
  onSignedOut,
}: {
  number: string;
  open: boolean;
  /** Where the details are; the chat is open at `/chat` under that. */
  details: string;
  /** How many of its messages are new, until it has been read here. */
  unread: number;
  /**
   * The request's version as the page around it last read it: where it moves on, the chat is read
   * again, so a message sent with the move shows in it (#328).
   */
  version?: number;
  onSignedOut: () => void;
}) {
  const held = useRequest(number, open, onSignedOut);
  const { request, problem, loading, load } = held;
  const readAt = useRef(version);

  useEffect(() => {
    if (version !== readAt.current) {
      readAt.current = version;
      load();
    }
  }, [version, load]);
  const top = useRef<HTMLDivElement>(null);
  const drawn = open && request !== undefined;

  /* It opens below what they were looking at, so they are taken down to it. */
  useEffect(() => {
    if (drawn) {
      top.current?.scrollIntoView({ block: 'start' });
    }
  }, [drawn]);

  return (
    <div ref={top} className="support-chat-below">
      <ChatLink
        href={open ? details : `${details}/chat`}
        unread={open ? 0 : request === undefined ? unread : held.unread}
        expanded={open}
      />

      {open ? (
        <>
          {problem === undefined ? null : (
            <Notice problem={problem} retrying={loading} onRetry={load} />
          )}
          {request === undefined ? (
            problem === undefined ? (
              <div className="skeleton support-request-skeleton" aria-hidden="true" />
            ) : null
          ) : (
            <Chat request={request} held={held} onSignedOut={onSignedOut} />
          )}
        </>
      ) : null}
    </div>
  );
}

/** Into the chat, with how much of it is new (the user, 21 December 2026). */
function ChatLink({
  href,
  unread,
  expanded,
}: {
  href: string;
  unread: number;
  /** Whether the chat is open under it, where that is where it opens. */
  expanded?: boolean;
}) {
  return (
    <a className="support-chat-link" href={href} aria-expanded={expanded}>
      <span className="support-chat-link-name">Chat</span>
      {unread === 0 ? null : <span className="support-unread">{unread} new</span>}
      <span className="support-chat-link-arrow" aria-hidden="true">
        ›
      </span>
    </a>
  );
}

/**
 * What the requester sent on the form, with its files: on the details, rather than the chat's first
 * message, where the mockup has it (the user, 21 December 2026). Anybody but the requester is told
 * who they are.
 */
export function Asked({ request }: { request: SupportRequestPage }) {
  return (
    <section className="support-asked" aria-labelledby="support-asked">
      <h2 id="support-asked">What's happening</h2>
      {request.reading === 'REQUESTER' ? null : (
        <p className="support-bubble-who">{request.requester}</p>
      )}
      <p className="support-bubble-text">{request.description}</p>
      <SentFiles files={request.files} />
      <time className="support-bubble-when" dateTime={request.createdAt}>
        {momentInWords(request.createdAt)}
      </time>
    </section>
  );
}

/** Every message, in time order (SUP 37). Nothing at all before the first. */
function Conversation({ messages }: { messages: SupportRequestPage['messages'] }) {
  return messages.length === 0 ? null : (
    <ol className="support-conversation" aria-label="Conversation">
      {messages.map((one) => (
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
  files,
  at,
  isNew,
}: {
  author: string;
  mine: boolean;
  internal: boolean;
  body: string;
  files: SupportFile[];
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
      {body === '' ? null : <p className="support-bubble-text">{body}</p>}
      <SentFiles files={files} />
      <time className="support-bubble-when" dateTime={at}>
        {momentInWords(at)}
      </time>
    </li>
  );
}

/**
 * Writing back, with text, files or both (SUP 40, #324).
 *
 * An agent or an admin chooses between a public reply and an internal note. While it is a note the
 * box is drawn as the notes are, and its button says so, so the two are hard to mix up (#323; the
 * user, 21 December 2026).
 */
function ReplyBox({
  number,
  draft,
  onDraft,
  files,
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
  files: ChosenFiles;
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
    if (draft.trim() === '' && files.files.length === 0) {
      setError(
        asNote
          ? 'Write a note or attach a file before you add it.'
          : 'Write a reply or attach a file before you send it.',
      );
      return;
    }

    setError(undefined);
    setSending(true);

    writeOnSupportRequest(number, draft, asNote ? 'INTERNAL' : 'PUBLIC', files.files)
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
        } else if (refused.field === 'files') {
          files.refuse(refused.what);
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

      <ChosenList chosen={files} disabled={sending} />
      <FilesError chosen={files} id={`${id}-files`} />

      {problem === undefined ? null : <Notice problem={problem} />}

      <div className="support-reply-foot">
        <AttachButton chosen={files} disabled={sending} errorId={`${id}-files`} />
        <button type="submit" className="support-button is-go" disabled={sending}>
          {asNote ? (sending ? 'Adding…' : 'Add note') : sending ? 'Sending…' : 'Send'}
        </button>
      </div>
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
export function momentInWords(iso: string): string {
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
