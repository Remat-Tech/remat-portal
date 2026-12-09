import { useCallback, useEffect, useState } from 'react';
import {
  DEAL_STAGES,
  type DealStage,
  isNotSignedIn,
  type PipelineEntry,
  wonDeals,
} from '../../api';
import { day, money } from '../../format';
import { Icon } from '../../Icon';
import { Notice, type Problem, problemFrom } from '../../problem';
import { STAGE_NAME } from './Deals';
import { When } from './MyPipeline';
import { todayInAccra } from './ReportParts';

/**
 * Won deals, at `#/clients/won`, to be taken through Implementation and Follow up (the user, 8
 * December 2026): an associate's own, inside My pipeline, and for a BD manager everybody's, inside
 * the company's, each with its owner. Which is the server's answer. Soonest next step first, as My pipeline, and each opens its client's page,
 * where it is moved on.
 */
export function WonView({
  everybodys,
  onSignedOut,
}: {
  /** Everybody's are listed, so whose each is is said. */
  everybodys: boolean;
  onSignedOut: () => void;
}) {
  const [entries, setEntries] = useState<PipelineEntry[] | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState<DealStage | ''>('');

  const load = useCallback(() => {
    wonDeals()
      .then((found) => {
        setEntries(found);
        setProblem(undefined);
      })
      .catch((error: unknown) => {
        if (isNotSignedIn(error)) {
          onSignedOut();
          return;
        }
        setProblem(problemFrom(error));
      });
  }, [onSignedOut]);

  useEffect(load, [load]);

  const today = todayInAccra();
  const all = entries ?? [];
  const wanted = search.trim().replace(/\s+/g, ' ').toLowerCase();
  const shown = all.filter(
    ({ deal }) =>
      deal.client.name.replace(/\s+/g, ' ').toLowerCase().includes(wanted) &&
      (stage === '' || deal.stage === stage),
  );
  /* Only the stages some won deal is at, so no choice finds nothing. */
  const stages = DEAL_STAGES.filter((one) => all.some(({ deal }) => deal.stage === one));

  return (
    <section className="clients-pipeline" aria-label="Won">
      {problem === undefined ? null : <Notice problem={problem} onRetry={load} />}

      {entries === undefined ? null : entries.length === 0 ? (
        <div className="notice plain">
          <p>
            {everybodys
              ? 'No deal has been won yet. Deals appear here once they close.'
              : 'You have no won deals yet. Yours appear here once they close.'}
          </p>
        </div>
      ) : (
        <>
          <div className="filter-bar clients-toolbar">
            <label className="filter-search">
              <Icon name="search" />
              <span className="visually-hidden">Search a client</span>
              <input
                type="search"
                value={search}
                placeholder="Search a client"
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
            <label>
              <span className="visually-hidden">Stage</span>
              <select
                value={stage}
                onChange={(event) => {
                  setStage(event.target.value as DealStage | '');
                }}
              >
                <option value="">All stages</option>
                {stages.map((one) => (
                  <option key={one} value={one}>
                    {STAGE_NAME[one]}
                  </option>
                ))}
              </select>
            </label>
            <span className="clients-toolbar-note">Sorted by what is due next</span>
          </div>

          {shown.length === 0 ? (
            <div className="notice plain">
              <p>No won deal matches that. Clear the search or the filter to see them.</p>
            </div>
          ) : (
            <div className="clients-panel">
              <table className="clients-deals">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    <th scope="col">Product</th>
                    <th scope="col">Stage</th>
                    {everybodys ? <th scope="col">Owner</th> : null}
                    <th scope="col" className="is-figure">
                      Value
                    </th>
                    <th scope="col">Won</th>
                    <th scope="col">Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ deal, clientType, nextStep, overdue }) => (
                    <tr key={deal.id} className={overdue ? 'is-overdue' : undefined}>
                      <td className="clients-pipeline-deal">
                        <a href={`#/clients/client/${deal.client.id}`}>{deal.client.name}</a>
                        <small>{clientType}</small>
                      </td>
                      <td data-label="Product">{deal.product.name}</td>
                      <td data-label="Stage">
                        <span className="clients-stage-chip">{STAGE_NAME[deal.stage]}</span>
                      </td>
                      {everybodys ? <td data-label="Owner">{deal.owner.name}</td> : null}
                      <td data-label="Value" className="is-figure">
                        {deal.value === null ? (
                          <span className="clients-gap">No value</span>
                        ) : (
                          <span>{money(deal.value)}</span>
                        )}
                      </td>
                      <td data-label="Won" className="clients-won-on">
                        {deal.endedOn === null ? '' : day(deal.endedOn)}
                      </td>
                      <td data-label="Next step" className="clients-pipeline-next">
                        {nextStep === null ? (
                          <span className="clients-gap">No next step</span>
                        ) : (
                          <>
                            <span className={overdue ? 'is-overdue' : undefined}>
                              {nextStep.description}
                              {nextStep.owner.id === deal.owner.id
                                ? null
                                : ` · ${nextStep.owner.name}’s`}
                            </span>
                            <When dueOn={nextStep.dueOn} overdue={overdue} today={today} />
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
