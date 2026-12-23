import { useCallback, useEffect, useId, useState } from 'react';
import {
  isNotSignedIn,
  isSupportRequestChanged,
  routeSupportRequest,
  SUPPORT_MESSAGE_LENGTH,
  type SupportAgentToChoose,
  type SupportIncomingRequest,
  type SupportRoutedRequest,
  type SupportRoutingChoices,
  supportRoutingChoices,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { InfoTip } from '../clients/ui';

/**
 * Routing the open request to an agent: a button, and the panel it opens under itself, not a
 * dialog. #326, Support SRS SUP 11 to SUP 13, drawn from the user's Admin Console mockup, without
 * its tags for what each agent handles, which nothing keeps (the user, 21 December 2026).
 */
export function RouteToAgent({
  request,
  onRouted,
  onChanged,
  onSignedOut,
}: {
  /** Wherever it was opened: Incoming, or All requests (#329). */
  request: Routable;
  onRouted: (routed: SupportRoutedRequest) => void;
  /** Somebody else changed it first: what the server said they did. */
  onChanged: (what: string) => void;
  onSignedOut: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="support-actions">
        <button
          type="button"
          className={`support-button${open ? ' is-ink' : ''}`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Route to agent…
        </button>
      </div>

      {open ? (
        <section id={id} className="support-route" aria-labelledby={`${id}-title`}>
          <h2 id={`${id}-title`}>Route this request to an agent</h2>
          <Panel
            request={request}
            onRouted={onRouted}
            onChanged={onChanged}
            onCancel={() => {
              setOpen(false);
            }}
            onSignedOut={onSignedOut}
          />
        </section>
      ) : null}
    </>
  );
}

/** What routing needs of the request. */
type Routable = Pick<SupportIncomingRequest, 'number' | 'priorityCode' | 'version'>;

type Errors = Partial<Record<'agentId' | 'priority' | 'note', string>>;

/** Who, at what priority, and anything they should know. */
function Panel({
  request,
  onRouted,
  onChanged,
  onCancel,
  onSignedOut,
}: {
  request: Routable;
  onRouted: (routed: SupportRoutedRequest) => void;
  onChanged: (what: string) => void;
  onCancel: () => void;
  onSignedOut: () => void;
}) {
  const id = useId();
  const [choices, setChoices] = useState<SupportRoutingChoices | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [agentId, setAgentId] = useState('');
  /* The one suggested, or confirmed before it was handed back; blank where nobody chose one, so
     nothing becomes Low by accident (the user, 21 December 2026). */
  const [priority, setPriority] = useState(request.priorityCode ?? '');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<Problem | undefined>(undefined);

  const load = useCallback(() => {
    setLoading(true);

    supportRoutingChoices(request.number)
      .then((found) => {
        setChoices(found);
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
  }, [request.number, onSignedOut]);

  useEffect(load, [load]);

  if (choices === undefined) {
    return problem !== undefined ? (
      <Notice problem={problem} retrying={loading} onRetry={load} />
    ) : (
      <div className="skeleton support-request-skeleton" aria-hidden="true" />
    );
  }

  const send = () => {
    /* The server's own words (routing.ts), said before anything is sent. */
    const found: Errors = {
      ...(agentId === '' ? { agentId: 'Choose an agent.' } : {}),
      ...(priority === '' ? { priority: 'Choose a priority.' } : {}),
    };
    setErrors(found);
    setProblem(undefined);
    if (Object.keys(found).length > 0) {
      return;
    }

    setSending(true);

    routeSupportRequest(request.number, { agentId, priority, note, version: request.version })
      .then(onRouted)
      .catch((refusal: unknown) => {
        if (isNotSignedIn(refusal)) {
          onSignedOut();
          return;
        }
        const refused = problemFrom(refusal);
        if (isSupportRequestChanged(refusal)) {
          onChanged(refused.what);
        } else if (refused.field === 'agentId') {
          /* Gone away since the list was drawn, so it is drawn again. */
          setErrors({ agentId: refused.what });
          setAgentId('');
          load();
        } else if (refused.field === 'priority' || refused.field === 'note') {
          setErrors({ [refused.field]: refused.what });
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
      className="support-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) {
          send();
        }
      }}
    >
      {choices.agents.length === 0 ? (
        <p className="support-empty">
          There is nobody to route this to. A portal system administrator grants the agent role.
        </p>
      ) : (
        <fieldset
          className="support-agents"
          disabled={sending}
          aria-describedby={errors.agentId === undefined ? undefined : `${id}-agent-error`}
        >
          <legend className="visually-hidden">Agent</legend>
          {choices.agents.map((one) => (
            <AgentChoice
              key={one.employeeId}
              agent={one}
              name={`${id}-agent`}
              chosen={one.employeeId === agentId}
              onChoose={() => {
                setAgentId(one.employeeId);
                setErrors((was) => ({ ...was, agentId: undefined }));
              }}
            />
          ))}
          {errors.agentId === undefined ? null : (
            <p id={`${id}-agent-error`} className="support-field-error" role="alert">
              {errors.agentId}
            </p>
          )}
        </fieldset>
      )}

      <div className="support-route-fields">
        <div className={`support-form-field${errors.priority === undefined ? '' : ' has-error'}`}>
          <div className="support-label-row">
            <label className="support-field-label" htmlFor={`${id}-priority`}>
              Confirm priority
            </label>
          </div>
          <select
            id={`${id}-priority`}
            className="support-input"
            required
            disabled={sending}
            value={priority}
            aria-invalid={errors.priority === undefined ? undefined : true}
            aria-describedby={errors.priority === undefined ? undefined : `${id}-priority-error`}
            onChange={(event) => {
              setPriority(event.target.value);
              setErrors((was) => ({ ...was, priority: undefined }));
            }}
          >
            {request.priorityCode === null ? <option value="" /> : null}
            {choices.priorities.map((one) => (
              <option key={one.code} value={one.code}>
                {one.label}
              </option>
            ))}
          </select>
          {errors.priority === undefined ? null : (
            <p id={`${id}-priority-error`} className="support-field-error" role="alert">
              {errors.priority}
            </p>
          )}
        </div>

        {choices.mayNote ? (
          <div className={`support-form-field${errors.note === undefined ? '' : ' has-error'}`}>
            <div className="support-label-row">
              <label className="support-field-label" htmlFor={`${id}-note`}>
                Note
              </label>
              <InfoTip
                about="the note"
                id={`${id}-note-about`}
                text="Optional. Anything the agent should know. It goes in the chat as an internal note, which the requester never sees."
              />
            </div>
            <textarea
              id={`${id}-note`}
              className="support-input"
              rows={2}
              value={note}
              maxLength={SUPPORT_MESSAGE_LENGTH}
              readOnly={sending}
              aria-invalid={errors.note === undefined ? undefined : true}
              aria-describedby={errors.note === undefined ? `${id}-note-about` : `${id}-note-error`}
              onChange={(event) => {
                setNote(event.target.value);
                setErrors((was) => ({ ...was, note: undefined }));
              }}
            />
            {errors.note === undefined ? null : (
              <p id={`${id}-note-error`} className="support-field-error" role="alert">
                {errors.note}
              </p>
            )}
          </div>
        ) : null}
      </div>

      {problem === undefined ? null : <Notice problem={problem} />}

      <div className="support-actions">
        <button
          type="submit"
          className="support-button is-go"
          disabled={sending || choices.agents.length === 0}
        >
          {sending ? 'Routing…' : 'Confirm'}
        </button>
        <button type="button" className="support-button" disabled={sending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** One agent: how busy they are, and whether they are in. One who is away cannot be chosen. */
function AgentChoice({
  agent,
  name,
  chosen,
  onChoose,
}: {
  agent: SupportAgentToChoose;
  name: string;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <label
      className={`support-agent${chosen ? ' is-chosen' : ''}${agent.available ? '' : ' is-away'}`}
    >
      <input
        type="radio"
        name={name}
        value={agent.employeeId}
        checked={chosen}
        disabled={!agent.available}
        onChange={onChoose}
      />
      <strong>{agent.name}</strong>
      <span className="support-agent-open">{agent.open} open</span>
      <span className="support-agent-standing">
        {agent.available ? 'Available' : 'Away · not offered'}
      </span>
    </label>
  );
}
