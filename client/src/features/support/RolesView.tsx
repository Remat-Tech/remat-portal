import { useCallback, useEffect, useState } from 'react';
import {
  endSupportRole,
  grantSupportRole,
  isNotSignedIn,
  type SupportGrant,
  type SupportRole,
  type SupportRoles,
  supportRoles,
} from '../../api';
import { momentDate } from '../../format';
import { Notice, type Problem, problemFrom } from '../../problem';
import { InfoTip } from '../clients/ui';

const ROLE_NAMES: Record<SupportRole, string> = {
  ADMIN: 'Admin',
  AGENT: 'Agent',
};

/**
 * Who holds which support role, a way to grant one, and a way to end each. #317, Support SRS
 * SUP 63. The mockups have no roles screen: it is the Admin Console's last tab, laid out as the
 * user chose on 10 December 2026, admins over agents and the grant below.
 *
 * A portal System Administrator's alone, which the server decides; the console draws this tab only
 * where `/api/support/me` said so.
 */
export function RolesView({ onSignedOut }: { onSignedOut: () => void }) {
  const [roles, setRoles] = useState<SupportRoles | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);

    supportRoles()
      .then((found) => {
        setRoles(found);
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
    <>
      <div className="support-title-row">
        <h1 className="support-title">Roles</h1>
        <InfoTip
          about="roles"
          text={
            'Admins see every new request and pass each one to an agent. Agents work the requests ' +
            'passed to them. Somebody can hold both. Only a portal system administrator can grant ' +
            'or end a role, and an ended role stays on the record.'
          }
        />
      </div>

      {problem === undefined ? null : (
        <Notice problem={problem} retrying={loading} onRetry={load} />
      )}

      {roles === undefined ? null : (
        <>
          <Holders
            role="ADMIN"
            title="Admins"
            nobody="Nobody is an admin yet. Requests cannot be passed to an agent until somebody is."
            roles={roles}
            onChanged={load}
            onSignedOut={onSignedOut}
          />
          <Holders
            role="AGENT"
            title="Agents"
            nobody="Nobody is an agent yet."
            roles={roles}
            onChanged={load}
            onSignedOut={onSignedOut}
          />
          <GrantForm roles={roles} onChanged={load} onSignedOut={onSignedOut} />
        </>
      )}
    </>
  );
}

/** Everybody holding one role. */
function Holders({
  role,
  title,
  nobody,
  roles,
  onChanged,
  onSignedOut,
}: {
  role: SupportRole;
  title: string;
  nobody: string;
  roles: SupportRoles;
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const holding = roles.grants.filter((one) => one.role === role);

  return (
    <section className="support-group" aria-labelledby={`support-holders-${role}`}>
      <h2 id={`support-holders-${role}`} className="support-label">
        {title}
      </h2>

      {holding.length === 0 ? (
        <p className="support-empty">{nobody}</p>
      ) : (
        <ul className="support-rows">
          {holding.map((one) => (
            <GrantRow key={one.id} grant={one} onChanged={onChanged} onSignedOut={onSignedOut} />
          ))}
        </ul>
      )}
    </section>
  );
}

function GrantRow({
  grant,
  onChanged,
  onSignedOut,
}: {
  grant: SupportGrant;
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const roleName = ROLE_NAMES[grant.role].toLowerCase();

  const end = () => {
    setBusy(true);

    endSupportRole(grant.id)
      .then(onChanged)
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        setProblem(problemFrom(error));
        setBusy(false);
      });
  };

  return (
    <li className="support-row">
      <div className="support-row-who">
        <strong>{grant.holder.name}</strong>
        {grant.holder.jobTitle === null ? null : (
          <span className="support-soft"> {grant.holder.jobTitle}</span>
        )}
        {grant.holder.current ? null : (
          <span className="support-gone"> Not at the company today</span>
        )}
      </div>

      <p className="support-row-when">
        Since {momentDate(grant.grantedAt)}, granted by {grant.grantedBy.name}
      </p>

      <div className="support-row-end">
        {asking ? (
          <>
            <span className="support-soft">
              End {grant.holder.name}&rsquo;s {roleName} role?
            </span>
            <button type="button" className="support-button is-ink" disabled={busy} onClick={end}>
              {busy ? 'Ending…' : 'End it'}
            </button>
            <button
              type="button"
              className="support-button"
              disabled={busy}
              onClick={() => {
                setAsking(false);
              }}
            >
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            className="support-button"
            onClick={() => {
              setAsking(true);
            }}
          >
            End<span className="visually-hidden">{` ${grant.holder.name}'s ${roleName} role`}</span>
          </button>
        )}
      </div>

      {problem === undefined ? null : <Notice problem={problem} />}
    </li>
  );
}

function GrantForm({
  roles,
  onChanged,
  onSignedOut,
}: {
  roles: SupportRoles;
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [role, setRole] = useState<SupportRole>('AGENT');
  const [granting, setGranting] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);

  const grant = () => {
    setGranting(true);
    setProblem(undefined);

    grantSupportRole(employeeId, role)
      .then(() => {
        setEmployeeId('');
        onChanged();
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        setProblem(problemFrom(error));
      })
      .finally(() => {
        setGranting(false);
      });
  };

  return (
    <section className="support-group" aria-labelledby="support-grant">
      <h2 id="support-grant" className="support-label">
        Grant a role
      </h2>

      <form
        className="support-grant"
        onSubmit={(event) => {
          event.preventDefault();
          grant();
        }}
      >
        <label>
          <span className="visually-hidden">Person</span>
          <select
            value={employeeId}
            disabled={granting}
            required
            onChange={(event) => {
              setEmployeeId(event.target.value);
            }}
          >
            <option value="">Choose somebody…</option>
            {roles.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.jobTitle === null ? '' : `, ${person.jobTitle}`}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span className="visually-hidden">Role</span>
          <select
            value={role}
            disabled={granting}
            onChange={(event) => {
              setRole(event.target.value as SupportRole);
            }}
          >
            <option value="AGENT">Agent</option>
            <option value="ADMIN">Admin</option>
          </select>
        </label>

        <button
          type="submit"
          className="support-button is-go"
          disabled={granting || employeeId === ''}
        >
          {granting ? 'Granting…' : 'Grant'}
        </button>
      </form>

      {problem === undefined ? null : <Notice problem={problem} />}
    </section>
  );
}
