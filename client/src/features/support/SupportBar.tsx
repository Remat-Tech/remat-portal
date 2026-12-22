import { useEffect, useId, useRef, useState } from 'react';

/** One of the consoles somebody has in Support. */
export interface Console {
  id: 'requests' | 'admin' | 'agent';
  /** As the menu lists it. */
  name: string;
  /** As the pill says it while it is open. */
  label: string;
  href: string;
}

/**
 * Support's bar, from the user's mockups: the way back to the portal on the left, the console
 * open in the middle, and who is signed in on the right.
 *
 * The pill in the middle says which console is open. For somebody with more than one it opens a
 * menu of the others (the user, 10 December 2026); for everybody else it is only a label.
 */
export function SupportBar({
  name,
  initials,
  consoles,
  here,
}: {
  name: string;
  initials: string;
  consoles: Console[];
  here: Console['id'];
}) {
  const open = consoles.find((one) => one.id === here) ?? consoles[0];

  return (
    <header className="support-bar">
      <a className="support-brand" href="#/" aria-label="Remat Portal home">
        <span className="support-logo" aria-hidden="true">
          R
        </span>
        Remat
      </a>

      {consoles.length > 1 ? (
        <Switcher consoles={consoles} open={open} />
      ) : (
        <p className="support-pill">
          <span className="support-pill-dot" aria-hidden="true" />
          {open.label}
        </p>
      )}

      <p className="support-whoami">
        <span className="support-avatar" aria-hidden="true">
          {initials}
        </span>
        <span className="support-whoami-name">{name}</span>
      </p>
    </header>
  );
}

/**
 * The pill as a way between consoles: a button that shows a list of links. Links rather than menu
 * items, since each console has an address of its own. Escape, a press elsewhere or following one
 * puts it away.
 */
function Switcher({ consoles, open }: { consoles: Console[]; open: Console }) {
  const [showing, setShowing] = useState(false);
  const listId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!showing) {
      return undefined;
    }

    const away = (event: MouseEvent) => {
      if (wrapper.current !== null && !wrapper.current.contains(event.target as Node)) {
        setShowing(false);
      }
    };
    document.addEventListener('mousedown', away);

    return () => {
      document.removeEventListener('mousedown', away);
    };
  }, [showing]);

  return (
    <div
      className="support-switcher"
      ref={wrapper}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && showing) {
          event.preventDefault();
          setShowing(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="support-pill"
        aria-expanded={showing}
        aria-controls={listId}
        onClick={() => {
          setShowing((was) => !was);
        }}
      >
        <span className="support-pill-dot" aria-hidden="true" />
        {open.label}
        <span className="visually-hidden">, switch console</span>
        <svg className="support-pill-caret" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>

      {showing ? (
        <ul id={listId} className="support-switcher-list">
          {consoles.map((one) => (
            <li key={one.id}>
              <a
                href={one.href}
                aria-current={one.id === open.id ? 'page' : undefined}
                onClick={() => {
                  setShowing(false);
                }}
              >
                {one.name}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
