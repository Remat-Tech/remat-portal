import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  isNotSignedIn,
  raiseSupportRequest,
  type SupportRaisedRequest,
  type SupportOfferedType,
  type SupportPriority,
  type SupportRequestForm,
  type SupportRequester,
  SUPPORT_DESCRIPTION_LENGTH,
  SUPPORT_TITLE_LENGTH,
  supportRequestForm,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { InfoTip } from '../clients/ui';

/**
 * The New request form, from the user's mockup: everybody's. #319, Support SRS SUP 01 to SUP 06.
 *
 * At `#/support/new`, opened from the New request button on My requests. What it is built from
 * is the server's answer, read on every load, so the requester's details are their record as it
 * stands now.
 */
export function NewRequest({
  initials,
  onSignedOut,
}: {
  /** The signed-in person's, as the bar shows them: the requester is always them. */
  initials: string;
  onSignedOut: () => void;
}) {
  const [form, setForm] = useState<SupportRequestForm | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [raised, setRaised] = useState<SupportRaisedRequest | undefined>(undefined);

  const load = useCallback(() => {
    setLoading(true);

    supportRequestForm()
      .then((found) => {
        setForm(found);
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

  return (
    <section className="support-panel support-form-panel" aria-labelledby="support-new-title">
      <a className="support-back" href="#/support/mine">
        <span aria-hidden="true">←</span> My requests
      </a>
      <h1 id="support-new-title" className="support-title">
        New request
      </h1>
      <p className="support-intro">
        Tell us what's wrong. An admin will send it to the right person.
      </p>

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      {raised !== undefined ? (
        <Raised raised={raised} />
      ) : form === undefined ? null : (
        <>
          <RequestingAs requester={form.requester} initials={initials} />
          <RequestFields
            types={form.types}
            priorities={form.priorities}
            onRaised={setRaised}
            onSignedOut={onSignedOut}
          />
        </>
      )}
    </section>
  );
}

/**
 * The request just raised. Until #320's confirmation page, which takes its place: the number, so
 * nothing is lost.
 */
function Raised({ raised }: { raised: SupportRaisedRequest }) {
  return (
    <p className="support-empty" role="status">
      Request <strong>{raised.number}</strong> is in, as New.
    </p>
  );
}

/**
 * Who is asking, as the portal has them (SUP 02): a card with their initials, name, department and
 * contact details (the user, 16 December 2026). Text, not boxes, so there is nothing to change.
 * The phone is left out where they have given none.
 */
function RequestingAs({ requester, initials }: { requester: SupportRequester; initials: string }) {
  return (
    <section className="support-requester" aria-label="Requesting as">
      <span className="support-avatar support-requester-avatar" aria-hidden="true">
        {initials}
      </span>
      <div className="support-requester-text">
        <p className="support-requester-name">{requester.name}</p>
        <p>{requester.department}</p>
        <p className="support-soft">{breakableEmail(requester.email)}</p>
        {requester.phone === null ? null : <p className="support-soft">{requester.phone}</p>}
      </div>
    </section>
  );
}

/** The boxes the form has, by the names the server gives them when it refuses one. */
type FieldName = 'requestTypeId' | 'title' | 'description' | 'priority';

type Errors = Partial<Record<FieldName, string>>;

const FIELD_ORDER: FieldName[] = ['requestTypeId', 'title', 'description', 'priority'];

/**
 * What is missing, in the server's own words (request.ts), so the form can say all of it at once
 * before anything is sent. The server checks again, and its word stands.
 */
function missing(typeId: string, title: string, description: string): Errors {
  const errors: Errors = {};

  if (typeId === '') {
    errors.requestTypeId = 'Choose what the request is about.';
  }
  if (title.trim() === '') {
    errors.title = 'Give the request a short title.';
  }
  if (description.trim() === '') {
    errors.description = "Say what's happening, in your own words.";
  }

  return errors;
}

function isAField(name: string | undefined): name is FieldName {
  return FIELD_ORDER.includes(name as FieldName);
}

/** What the employee fills in. */
function RequestFields({
  types,
  priorities,
  onRaised,
  onSignedOut,
}: {
  types: SupportOfferedType[];
  priorities: SupportPriority[] | null;
  onRaised: (raised: SupportRaisedRequest) => void;
  onSignedOut: () => void;
}) {
  /* Blank until they choose, so nothing is filed under the first type by accident (the user,
     16 December 2026). */
  const [typeId, setTypeId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  /* The code suggested, or empty for none. */
  const [priority, setPriority] = useState('');
  const [sending, setSending] = useState(false);
  /* Each beside its box. */
  const [errors, setErrors] = useState<Errors>({});
  /* A refusal that names no box, shown over the button. */
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);

  /** Puts the cursor in the first box that needs fixing, once its message is drawn. */
  const focusFirst = (found: Errors) => {
    const first = FIELD_ORDER.find((name) => found[name] !== undefined);
    if (first === undefined) {
      return;
    }

    requestAnimationFrame(() => {
      form.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
    });
  };

  /** Changing a box puts its message away: it was about what was there before. */
  const edited = (name: FieldName) => {
    setErrors((was) => {
      if (was[name] === undefined) {
        return was;
      }
      const now = { ...was };
      delete now[name];
      return now;
    });
  };

  const submit = () => {
    const found = missing(typeId, title, description);
    setErrors(found);
    setProblem(undefined);
    if (Object.keys(found).length > 0) {
      focusFirst(found);
      return;
    }

    setSending(true);

    raiseSupportRequest({
      requestTypeId: typeId,
      title,
      description,
      priority: priority === '' ? null : priority,
    })
      .then(onRaised)
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        const refused = problemFrom(error);
        if (isAField(refused.field)) {
          const named = { [refused.field]: refused.what };
          setErrors(named);
          focusFirst(named);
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
      ref={form}
      className="support-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) {
          submit();
        }
      }}
    >
      <Field label="Request type" error={errors.requestTypeId}>
        {(control) => (
          <select
            {...control}
            data-field="requestTypeId"
            className="support-input"
            required
            value={typeId}
            onChange={(event) => {
              setTypeId(event.target.value);
              edited('requestTypeId');
            }}
          >
            <option value="" />
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        )}
      </Field>

      <Field
        label="Title"
        error={errors.title}
        note={`${String(title.length)} of ${String(SUPPORT_TITLE_LENGTH)}`}
      >
        {(control) => (
          <input
            {...control}
            data-field="title"
            className="support-input"
            value={title}
            maxLength={SUPPORT_TITLE_LENGTH}
            required
            onChange={(event) => {
              setTitle(event.target.value);
              edited('title');
            }}
          />
        )}
      </Field>

      <Field
        label="What's happening?"
        error={errors.description}
        note={`${String(description.length)} of ${String(SUPPORT_DESCRIPTION_LENGTH)}`}
      >
        {(control) => (
          <textarea
            {...control}
            data-field="description"
            className="support-input"
            rows={5}
            value={description}
            maxLength={SUPPORT_DESCRIPTION_LENGTH}
            required
            onChange={(event) => {
              setDescription(event.target.value);
              edited('description');
            }}
          />
        )}
      </Field>

      {priorities === null ? null : (
        <PriorityChoice
          priorities={priorities}
          chosen={priority}
          error={errors.priority}
          onChoose={(code) => {
            setPriority(code);
            edited('priority');
          }}
        />
      )}

      {problem === undefined ? null : <Notice problem={problem} />}

      <button type="submit" className="support-button is-go support-submit" disabled={sending}>
        {sending ? 'Sending…' : 'Submit request'}
      </button>
    </form>
  );
}

/**
 * The priority the requester suggests, if any (SUP 05): a card for each, least urgent first as the
 * mockup draws them, with what it means behind an (i) by its name (the user, 16 December 2026). Optional, so tapping the chosen one again clears it (the
 * user, 16 December 2026). Not drawn at all where the admin has turned suggesting off.
 */
function PriorityChoice({
  priorities,
  chosen,
  error,
  onChoose,
}: {
  priorities: SupportPriority[];
  chosen: string;
  /** The server's refusal of what was suggested, if it refused it. */
  error: string | undefined;
  onChoose: (code: string) => void;
}) {
  const name = useId();
  const errorId = useId();
  const leastUrgentFirst = [...priorities].sort((a, b) => b.rank - a.rank);

  return (
    <fieldset
      className={`support-priorities${error === undefined ? '' : ' has-error'}`}
      aria-describedby={error === undefined ? undefined : errorId}
    >
      <legend className="support-field-label">
        Priority{' '}
        <InfoTip
          about="priority"
          text="Optional. The admin confirms it when they pass your request to an agent."
        />
      </legend>

      <div className="support-priority-cards">
        {leastUrgentFirst.map((one, index) => (
          <div
            key={one.code}
            className={`support-priority-card${chosen === one.code ? ' is-chosen' : ''}`}
          >
            <label className="support-priority-choice">
              <input
                type="radio"
                name={name}
                value={one.code}
                data-field={index === 0 ? 'priority' : undefined}
                checked={chosen === one.code}
                aria-describedby={`${name}-${one.code}`}
                onChange={() => {
                  onChoose(one.code);
                }}
                onClick={() => {
                  if (chosen === one.code) {
                    onChoose('');
                  }
                }}
              />
              <strong>{one.label}</strong>
            </label>
            <InfoTip about={one.label} text={one.meaning} id={`${name}-${one.code}`} />
          </div>
        ))}
      </div>

      {error === undefined ? null : (
        <p id={errorId} className="support-field-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** What a box needs from its field, to be named, described and marked wrong. */
interface Control {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

/**
 * One box on the form: its label over it, and under it how much of its limit is used and what is
 * wrong with it, if anything. The message names what to do (NFR USA 03).
 */
function Field({
  label,
  error,
  note,
  children,
}: {
  label: string;
  error?: string;
  /** Always shown under the box, such as how many characters are used. */
  note?: string;
  children: (control: Control) => ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const errorId = `${id}-error`;
  const describedBy =
    [error === undefined ? null : errorId, note === undefined ? null : noteId]
      .filter((one) => one !== null)
      .join(' ') || undefined;

  return (
    <div className={`support-form-field${error === undefined ? '' : ' has-error'}`}>
      <label className="support-field-label" htmlFor={id}>
        {label}
      </label>
      {children({
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error === undefined ? undefined : true,
      })}
      {error === undefined && note === undefined ? null : (
        <div className="support-field-under">
          {error === undefined ? null : (
            <p id={errorId} className="support-field-error">
              {error}
            </p>
          )}
          {note === undefined ? null : (
            <span id={noteId} className="support-soft support-count">
              {note}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** An email that may break onto a second line after its @, and nowhere else. */
function breakableEmail(email: string): ReactNode {
  const at = email.indexOf('@');

  return at === -1 ? (
    email
  ) : (
    <>
      {email.slice(0, at + 1)}
      <wbr />
      {email.slice(at + 1)}
    </>
  );
}
