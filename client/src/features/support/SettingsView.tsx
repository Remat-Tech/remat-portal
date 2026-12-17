import { useCallback, useEffect, useId, useState } from 'react';
import {
  addSupportType,
  changeSupportSettings,
  isNotSignedIn,
  moveSupportType,
  renameSupportType,
  restoreSupportType,
  retireSupportType,
  rewordSupportPriority,
  SUPPORT_MEANING_LENGTH,
  type SupportPriority,
  type SupportRequestType,
  type SupportSetup,
  supportSetup,
} from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { InfoTip } from '../clients/ui';

/**
 * The Admin Console's Settings tab: the lists the request form is built from, and whether it asks
 * for a priority. #318, Support SRS SUP 50 to SUP 52.
 *
 * The mockups name the tab but do not draw it. Laid out as the user chose on 10 December 2026:
 * request types, priorities and the setting, one above the other; types moved with arrows, and a
 * retired type listed last with a way to restore it.
 *
 * Every change answers with the whole tab as the server now holds it, which is what is drawn.
 */
export function SettingsView({ onSignedOut }: { onSignedOut: () => void }) {
  const [setup, setSetup] = useState<SupportSetup | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);

    supportSetup()
      .then((found) => {
        setSetup(found);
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

  /**
   * Runs one change, drawing what the server answered. Its refusal is handed back for the part of
   * the screen that asked, rather than shown at the top.
   */
  const change = useCallback(
    async (work: () => Promise<SupportSetup | undefined>): Promise<Problem | undefined> => {
      try {
        const now = await work();
        if (now === undefined) {
          load();
        } else {
          setSetup(now);
        }
        return undefined;
      } catch (error) {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return undefined;
        }
        return problemFrom(error);
      }
    },
    [load, onSignedOut],
  );

  return (
    <>
      <h1 className="support-title">Settings</h1>

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      {setup === undefined ? null : (
        <>
          <RequestTypes types={setup.types} change={change} />
          <Priorities priorities={setup.priorities} change={change} />
          <Suggesting allowed={setup.employeesMaySuggestPriority} change={change} />
        </>
      )}
    </>
  );
}

type Change = (work: () => Promise<SupportSetup | undefined>) => Promise<Problem | undefined>;

/* ------------------------------------------------------------------- request types */

function RequestTypes({ types, change }: { types: SupportRequestType[]; change: Change }) {
  const offered = types.filter((one) => one.retiredAt === null);
  const retired = types.filter((one) => one.retiredAt !== null);

  return (
    <section className="support-group" aria-labelledby="support-types">
      <div className="support-label-row">
        <h2 id="support-types" className="support-label">
          Request types
        </h2>
        <InfoTip
          about="request types"
          text={
            'The form offers these, in this order, for somebody to say what their request is ' +
            'about. A retired type is not offered any more, but stays on the requests that used ' +
            'it, and can be restored.'
          }
        />
      </div>

      <ul className="support-rows">
        {offered.map((type, index) => (
          <TypeRow
            key={type.id}
            type={type}
            first={index === 0}
            last={index === offered.length - 1}
            change={change}
          />
        ))}
        {retired.map((type) => (
          <TypeRow key={type.id} type={type} first last change={change} />
        ))}
      </ul>

      <AddType change={change} />
    </section>
  );
}

function TypeRow({
  type,
  first,
  last,
  change,
}: {
  type: SupportRequestType;
  first: boolean;
  last: boolean;
  change: Change;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(type.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const inputId = useId();
  const isRetired = type.retiredAt !== null;

  const run = (work: () => Promise<SupportSetup>, then?: () => void) => {
    setBusy(true);
    setProblem(undefined);

    void change(work).then((refused) => {
      setBusy(false);
      setProblem(refused);
      if (refused === undefined) {
        then?.();
      }
    });
  };

  return (
    <li className={`support-row support-type${isRetired ? ' is-retired' : ''}`}>
      {renaming ? (
        <form
          className="support-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            run(
              () => renameSupportType(type.id, name),
              () => {
                setRenaming(false);
              },
            );
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">
            New name for {type.name}
          </label>
          <input
            id={inputId}
            className="support-input"
            value={name}
            maxLength={80}
            disabled={busy}
            required
            autoFocus
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <button type="submit" className="support-button is-ink" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="support-button"
            disabled={busy}
            onClick={() => {
              setRenaming(false);
              setName(type.name);
              setProblem(undefined);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <>
          <div className="support-row-who">
            <strong>{type.name}</strong>
            {isRetired ? <span className="support-tag">Retired</span> : null}
          </div>

          <div className="support-row-end">
            {isRetired ? null : (
              <>
                <button
                  type="button"
                  className="support-arrow"
                  disabled={busy || first}
                  aria-label={`Move ${type.name} up`}
                  onClick={() => {
                    run(() => moveSupportType(type.id, 'up'));
                  }}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className="support-arrow"
                  disabled={busy || last}
                  aria-label={`Move ${type.name} down`}
                  onClick={() => {
                    run(() => moveSupportType(type.id, 'down'));
                  }}
                >
                  <span aria-hidden="true">↓</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="support-button"
              disabled={busy}
              onClick={() => {
                setName(type.name);
                setRenaming(true);
              }}
            >
              Rename<span className="visually-hidden">{` ${type.name}`}</span>
            </button>

            <button
              type="button"
              className="support-button"
              disabled={busy}
              onClick={() => {
                run(() => (isRetired ? restoreSupportType(type.id) : retireSupportType(type.id)));
              }}
            >
              {isRetired ? 'Restore' : 'Retire'}
              <span className="visually-hidden">{` ${type.name}`}</span>
            </button>
          </div>
        </>
      )}

      {problem === undefined ? null : <Notice problem={problem} />}
    </li>
  );
}

function AddType({ change }: { change: Change }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const inputId = useId();

  return (
    <>
      <form
        className="support-add"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setProblem(undefined);

          void change(async () => {
            await addSupportType(name);
            return undefined;
          }).then((refused) => {
            setBusy(false);
            setProblem(refused);
            if (refused === undefined) {
              setName('');
            }
          });
        }}
      >
        <label htmlFor={inputId} className="support-field-label">
          New request type
        </label>
        <div className="support-add-row">
          <input
            id={inputId}
            className="support-input"
            value={name}
            maxLength={80}
            disabled={busy}
            required
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <button
            type="submit"
            className="support-button is-go"
            disabled={busy || name.trim() === ''}
          >
            {busy ? 'Adding…' : 'Add'}
          </button>
        </div>
      </form>

      {problem === undefined ? null : <Notice problem={problem} />}
    </>
  );
}

/* ---------------------------------------------------------------------- priorities */

function Priorities({ priorities, change }: { priorities: SupportPriority[]; change: Change }) {
  return (
    <section className="support-group" aria-labelledby="support-priorities">
      <div className="support-label-row">
        <h2 id="support-priorities" className="support-label">
          Priorities
        </h2>
        <InfoTip
          about="priorities"
          text={
            'The form shows each meaning behind an (i) by its priority, so that somebody can tell ' +
            'which to ' +
            `suggest. Up to ${String(SUPPORT_MEANING_LENGTH)} characters each. The four ` +
            'priorities and their order are fixed.'
          }
        />
      </div>

      <ul className="support-rows">
        {priorities.map((priority) => (
          <PriorityRow key={priority.code} priority={priority} change={change} />
        ))}
      </ul>
    </section>
  );
}

function PriorityRow({ priority, change }: { priority: SupportPriority; change: Change }) {
  const [editing, setEditing] = useState(false);
  const [meaning, setMeaning] = useState(priority.meaning);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const inputId = useId();
  const countId = useId();

  return (
    <li className="support-row support-priority">
      <strong className="support-priority-name">{priority.label}</strong>

      {editing ? (
        <form
          className="support-meaning-form"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setProblem(undefined);

            void change(() => rewordSupportPriority(priority.code, meaning)).then((refused) => {
              setBusy(false);
              setProblem(refused);
              if (refused === undefined) {
                setEditing(false);
              }
            });
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">
            What {priority.label} means
          </label>
          <textarea
            id={inputId}
            className="support-input"
            rows={2}
            value={meaning}
            maxLength={SUPPORT_MEANING_LENGTH}
            disabled={busy}
            required
            autoFocus
            aria-describedby={countId}
            onChange={(event) => {
              setMeaning(event.target.value);
            }}
          />
          <div className="support-meaning-buttons">
            <span id={countId} className="support-soft support-count">
              {meaning.length} of {SUPPORT_MEANING_LENGTH}
            </span>
            <button type="submit" className="support-button is-ink" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="support-button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setMeaning(priority.meaning);
                setProblem(undefined);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="support-priority-meaning">{priority.meaning}</p>
          <div className="support-row-end">
            <button
              type="button"
              className="support-button"
              onClick={() => {
                setMeaning(priority.meaning);
                setEditing(true);
              }}
            >
              Edit<span className="visually-hidden">{` what ${priority.label} means`}</span>
            </button>
          </div>
        </>
      )}

      {problem === undefined ? null : <Notice problem={problem} />}
    </li>
  );
}

/* ---------------------------------------------------------------------- the setting */

function Suggesting({ allowed, change }: { allowed: boolean; change: Change }) {
  /* What was just chosen, shown while it saves, so the box answers the press at once. Put back
     to the server's answer either way. */
  const [choosing, setChoosing] = useState<boolean | undefined>(undefined);
  const busy = choosing !== undefined;
  const [problem, setProblem] = useState<Problem | undefined>(undefined);

  return (
    <section className="support-group" aria-labelledby="support-requests">
      <h2 id="support-requests" className="support-label">
        Requests
      </h2>

      <div className="support-row support-setting">
        <label className="support-check">
          <input
            type="checkbox"
            checked={choosing ?? allowed}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.checked;
              setChoosing(next);
              setProblem(undefined);

              void change(() => changeSupportSettings(next)).then((refused) => {
                setChoosing(undefined);
                setProblem(refused);
              });
            }}
          />
          Employees may suggest a priority
        </label>
        <InfoTip
          about="suggesting a priority"
          text={
            'When on, the request form offers the four priorities and their meanings, and an ' +
            'admin confirms the one suggested. When off, the form asks for none and a request ' +
            'starts at Low until an admin confirms its priority. Saved as soon as it is changed.'
          }
        />
      </div>

      {problem === undefined ? null : <Notice problem={problem} />}
    </section>
  );
}
