import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, type ClientsStanding, isNotSignedIn } from '../../api';
import { day } from '../../format';
import { Icon } from '../../Icon';
import { type Problem, problemFrom } from '../../problem';

/**
 * What every clients screen draws the same way: a dialog for adding or changing one thing, a
 * labelled field with the server's sentence under it, an info tip, and a field nobody has filled
 * in. #293, #276.
 */

/** The path after `#/` in the address, `clients/client/7`, kept up to date as it changes. */
export function useAddress(): string {
  return useSyncExternalStore(subscribe, pathInTheAddress, () => '');
}

function subscribe(changed: () => void): () => void {
  window.addEventListener('hashchange', changed);

  return () => {
    window.removeEventListener('hashchange', changed);
  };
}

function pathInTheAddress(): string {
  return window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
}

/**
 * A field nobody has filled in, said by name: "No email", never a blank that cannot be told from
 * one still loading (CLI 06). A gap somebody can see is a gap somebody can fill.
 */
export function Missing({ what }: { what: string }) {
  return <span className="clients-missing">No {what}</span>;
}

/**
 * A dialog over the page, for adding or changing one thing. The browser's own `<dialog>`: it
 * keeps focus inside while open, closes on Escape, and hands focus back to the button that
 * opened it. Clicking the shaded page around it closes it too.
 */
export function Dialog({
  title,
  intro,
  wide = false,
  onClose,
  children,
}: {
  title: string;
  intro?: string;
  /** Room for two fields side by side, as logging an activity wants. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;

    if (element !== null && !element.open) {
      element.showModal();
    }

    return () => {
      element?.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`clients-dialog${wide ? ' is-wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        /* Escape. Closed by the page, so the page's state and the dialog never disagree. */
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        /* Only the shade around the panel is the dialog itself; the panel fills the rest. */
        if (event.target === dialog.current) {
          onClose();
        }
      }}
    >
      <div className="clients-dialog-panel">
        <header className="clients-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="iconic" aria-label="Close" onClick={onClose}>
            <Icon name="cross" />
          </button>
        </header>
        {intro === undefined ? null : <p className="muted">{intro}</p>}
        {children}
      </div>
    </dialog>
  );
}

/**
 * A labelled field, and the server's sentence when it is about this field. Any instruction is
 * behind an info icon beside the label, never in or under the box (the user, 8 December 2026).
 */
export function Field({
  label,
  hint,
  consequence,
  error,
  children,
}: {
  label: string;
  /** How to fill it in, behind the info icon. */
  hint?: string;
  /** What follows from what is in it now, which is always shown. */
  consequence?: string;
  error?: string;
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const consequenceId = `${id}-consequence`;
  const errorId = `${id}-error`;
  const describedBy =
    [
      hint === undefined ? null : hintId,
      consequence === undefined ? null : consequenceId,
      error === undefined ? null : errorId,
    ]
      .filter((one) => one !== null)
      .join(' ') || undefined;

  return (
    <div className={`clients-field${error === undefined ? '' : ' has-error'}`}>
      <div className="clients-field-head">
        <label htmlFor={id}>{label}</label>
        {hint === undefined ? null : <InfoTip id={hintId} about={label} text={hint} />}
      </div>
      {children({ id, describedBy })}
      {consequence === undefined ? null : (
        <p id={consequenceId} className="clients-field-hint">
          {consequence}
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} className="clients-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A button that opens a short menu to pick from. A menu button as a screen reader expects one: it
 * says it has a menu and whether it is open, the arrow keys move between the items, Escape or a
 * click anywhere else closes it, and focus goes back to the button.
 */
export function MenuButton<What extends string>({
  label,
  className,
  disabled = false,
  items,
  onPick,
  children,
}: {
  /** What the menu is of, and the button's name for a screen reader. */
  label: string;
  className?: string;
  disabled?: boolean;
  /** `blocked` is why one cannot be picked, where it cannot. */
  items: readonly { what: What; label: string; hint?: string; blocked?: string }[];
  onPick: (what: What) => void;
  /** What is drawn on the button. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapper = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);

  /* A click anywhere outside closes it. */
  useEffect(() => {
    if (!open) {
      return;
    }

    const away = (event: MouseEvent) => {
      if (wrapper.current !== null && !wrapper.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', away);

    return () => {
      document.removeEventListener('mousedown', away);
    };
  }, [open]);

  /* Opened, the first item that can be chosen takes focus, so the keys work straight away. */
  useEffect(() => {
    if (open) {
      wrapper.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
    }
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const move = (from: HTMLElement, step: 1 | -1) => {
    const enabled = Array.from(
      wrapper.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
        [],
    );
    const at = enabled.indexOf(from as HTMLButtonElement);

    enabled[(at + step + enabled.length) % enabled.length]?.focus();
  };

  return (
    <div className="clients-add" ref={wrapper}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={disabled}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {children}
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className="clients-add-menu"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              move(event.target as HTMLElement, event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Tab') {
              setOpen(false);
            }
          }}
        >
          {items.map((item) => (
            <button
              key={item.what}
              type="button"
              role="menuitem"
              disabled={item.blocked !== undefined}
              onClick={() => {
                setOpen(false);
                onPick(item.what);
              }}
            >
              <span>{item.label}</span>
              {(item.blocked ?? item.hint) === undefined ? null : (
                <small>{item.blocked ?? item.hint}</small>
              )}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * An info icon whose text appears beside it: on hover, on keyboard focus, and on a tap, since a
 * phone has no hover. A screen reader is given the text as the button's description, so it is
 * read whether or not it is shown. Escape, or a tap elsewhere, puts it away.
 */
export function InfoTip({
  text,
  about = 'this page',
  id,
}: {
  text: string;
  /** What it is about, for a screen reader: a field's label. */
  about?: string;
  /** The text's own id, where a field is described by it too. */
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const ownId = useId();
  const tipId = id ?? ownId;

  return (
    <span className={`clients-info${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="clients-info-button"
        aria-label={`About ${about}`}
        aria-describedby={tipId}
        aria-expanded={open}
        onClick={() => {
          setOpen((was) => !was);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            /* The tip alone, not the dialog it is in. */
            event.preventDefault();
            setOpen(false);
          }
        }}
      >
        <Icon name="info" />
      </button>
      <span id={tipId} role="tooltip" className="clients-info-tip">
        {text}
      </span>
    </span>
  );
}

/**
 * Sending one form, and what came of it: busy while it runs, closed when it is done, and the
 * server's sentence kept beside the field it was about.
 *
 * `fieldOfCode` names the field for a refusal the server sends without one, such as a client
 * name already recorded, which is about the name.
 */
export function useSending(
  onDone: () => void,
  onSignedOut: () => void,
  fieldOfCode: Readonly<Record<string, string>> = {},
) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [field, setField] = useState<string | undefined>(undefined);

  const send = (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    setField(undefined);

    work()
      .then(() => {
        setBusy(false);
        onDone();
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }

        const found = problemFrom(error);
        setProblem(found);
        setField(found.field ?? (error instanceof ApiError ? fieldOfCode[error.code] : undefined));
        setBusy(false);
      });
  };

  return {
    busy,
    send,
    /** The server's sentence, where it was about this field. */
    errorFor: (name: string) => (field === name ? problem?.what : undefined),
    /** Anything not about one of these fields, for across the foot of the form. */
    other: (fields: readonly string[]) =>
      problem !== undefined && (field === undefined || !fields.includes(field))
        ? problem
        : undefined,
  };
}

/** The foot of a dialog's form: cancel, and the one thing it does. */
export function DialogFoot({
  busy,
  disabled = false,
  doing,
  done,
  onCancel,
}: {
  busy: boolean;
  disabled?: boolean;
  /** "Saving…". */
  doing: string;
  /** "Save". */
  done: string;
  onCancel: () => void;
}) {
  return (
    <footer className="clients-dialog-foot">
      <button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="primary" disabled={busy || disabled}>
        {busy ? doing : done}
      </button>
    </footer>
  );
}

/**
 * Why somebody can no longer look after their clients, deals or POCs, in a few words (CLI 96):
 * "Left 3 Nov 2026", "Suspended", "Not started yet", "No clients role". #289.
 */
export function standingInWords(standing: ClientsStanding): string {
  switch (standing.reason) {
    case 'LEFT':
      return standing.exitDate === null ? 'Left' : `Left ${day(standing.exitDate)}`;
    case 'SUSPENDED':
      return 'Suspended';
    case 'NOT_STARTED':
      return 'Not started yet';
    case 'NO_ROLE':
      return 'No clients role';
  }
}
