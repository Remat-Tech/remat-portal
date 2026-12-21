import { useCallback, useEffect, useState } from 'react';
import { isNotSignedIn, type SupportRequestAtAGlance, supportRequestPage } from '../../api';
import { Notice, type Problem, problemFrom } from '../../problem';
import { requestAddress } from './MyRequests';
import { statusForTheRequester } from './status';

/**
 * The confirmation once a request is in, from the user's mockup: everybody's. #320, Support
 * SRS SUP 06.
 *
 * At `#/support/submitted/<number>`, which the form moves to in its own place once the server has
 * the request, so Back does not return to an emptied form. Straight after submitting it shows the
 * server's answer to the submission; opened any other way, a refresh included, it reads the request
 * back by its number, so nothing is raised twice. Only its requester is thanked for it: its agent
 * and an admin, who may open the request (#322), are sent on to it, and for anybody else the
 * server answers not found, as for a number that is nobody's (SUP 65).
 */
export function Submitted({
  number,
  raised,
  onSignedOut,
}: {
  /** From the address. */
  number: string;
  /** The request this page has just raised, if it has. */
  raised: SupportRequestAtAGlance | undefined;
  onSignedOut: () => void;
}) {
  const justRaised = raised?.number === number ? raised : undefined;
  const [readBack, setReadBack] = useState<SupportRequestAtAGlance | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);

    supportRequestPage(number)
      .then((found) => {
        if (found.reading !== 'REQUESTER') {
          window.location.replace(requestAddress(found.number));
          return;
        }
        setReadBack(found);
        setProblem(undefined);
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        setReadBack(undefined);
        setProblem(problemFrom(error));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [number, onSignedOut]);

  useEffect(() => {
    if (justRaised === undefined) {
      load();
    }
  }, [justRaised, load]);

  const shown = justRaised ?? (readBack?.number === number ? readBack : undefined);

  if (shown === undefined) {
    return problem === undefined ? null : (
      <Notice problem={problem} retrying={loading} onRetry={load} />
    );
  }

  return <Confirmation request={shown} />;
}

function Confirmation({ request }: { request: SupportRequestAtAGlance }) {
  return (
    <section className="support-panel support-confirm" aria-labelledby="support-confirm-title">
      <p className="support-eyebrow">Request submitted</p>
      <h1 id="support-confirm-title" className="support-title">
        We've got it
      </h1>

      <p className="support-ticket-chip">
        <TicketIcon />
        <span className="visually-hidden">Request number </span>
        {request.number}
      </p>

      <hr className="support-perforation" />

      <dl className="support-facts">
        <div className="support-fact">
          <dt>Status</dt>
          {/* Where it stands now, which need not be New (the user, 17 December 2026), in the
              requester's words (#321). */}
          <dd>{statusForTheRequester(request.status)}</dd>
        </div>
        <div className="support-fact">
          <dt>Type</dt>
          <dd>{request.requestType}</dd>
        </div>
      </dl>

      {/* The mockup's words as drawn, before #337 sends the email (the user, 16 December 2026). */}
      <p className="support-confirm-next">
        We've emailed you a confirmation. An admin will pass it to an agent, and you'll hear from us
        when they do.
      </p>

      <div className="support-confirm-actions">
        <a className="support-button is-ink" href="#/support/mine">
          Go to my requests
        </a>
        <a className="support-button" href="#/support/new">
          Make another request
        </a>
      </div>
    </section>
  );
}

/** A ticket, as the mockup draws beside the number. */
function TicketIcon() {
  return (
    <svg className="support-ticket-icon" viewBox="0 0 20 16" aria-hidden="true">
      <rect
        x="1.5"
        y="2"
        width="17"
        height="12"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="6" cy="6.5" r="1" fill="currentColor" />
      <circle cx="6" cy="9.5" r="1" fill="currentColor" />
    </svg>
  );
}
