import { describe, expect, it } from 'vitest';
import { type Actor, signedInAs, theSystem } from '../../src/core/auth/actor.js';
import { Guard } from '../../src/core/auth/policy.js';
import { visibleApps } from '../../src/core/portal/app-visibility.js';
import { supportPolicy } from '../../src/apps/support/policy.js';
import { SUPPORT_ROLES, type SupportRole } from '../../src/apps/support/role.js';
import { supportVisibility } from '../../src/apps/support/visibility.js';
import { recordingDenials } from '../support/recording-denials.js';

/**
 * Who may do what in support so far. #317, #318, Support TDD 12, SRS SUP 50 to SUP 52, SUP 62,
 * SUP 63.
 *
 * Over every combination of support roles held, with and without System Administrator, and the
 * system itself.
 */

/** Every subset of the two roles: none, either, both. */
const HOLDINGS: SupportRole[][] = [[], ...SUPPORT_ROLES.map((one) => [one]), [...SUPPORT_ROLES]];

const ASKERS: { name: string; actor: Actor }[] = [
  { name: 'somebody', actor: signedInAs('7', { roles: ['EMPLOYEE'], isManager: false }) },
  {
    name: 'an HR administrator and manager',
    actor: signedInAs('7', { roles: ['EMPLOYEE', 'HR_ADMIN', 'HR_OFFICER'], isManager: true }),
  },
  {
    name: 'a System Administrator',
    actor: signedInAs('7', { roles: ['EMPLOYEE', 'SYS_ADMIN'], isManager: false }),
  },
  { name: 'the system', actor: theSystem('a test') },
];

const CASES = ASKERS.flatMap(({ name, actor }) =>
  HOLDINGS.map((holds) => ({
    label: `${name} holding ${holds.length === 0 ? 'no support role' : holds.join(' and ')}`,
    name,
    actor,
    holds,
  })),
);

describe('the support tile', () => {
  it.each(CASES)('is shown to $label, and refuses nobody', async ({ actor }) => {
    const denials = recordingDenials();

    expect(await visibleApps(actor, [supportVisibility(new Guard(denials))])).toEqual(['support']);
    expect(denials.entries).toEqual([]);
  });
});

describe('the roles screen', () => {
  it.each(CASES)('is for $label only as a person who administers', ({ name, actor, holds }) => {
    expect(supportPolicy.manageRoles(actor).allowed).toBe(name === 'a System Administrator');
    /* Whatever support roles they hold: an admin does not grant roles (SRS open item 1). */
    expect(supportPolicy.manageRoles(actor).allowed).toBe(
      supportPolicy.manageRoles(actor, '1').allowed,
    );
    void holds;
  });

  it('tells anybody refused who grants roles', () => {
    expect(
      supportPolicy.manageRoles(signedInAs('7', { roles: ['EMPLOYEE'], isManager: false })).told,
    ).toBe(
      'Roles in support are granted and ended by a portal system administrator. Ask one of them.',
    );
  });
});

describe('raising a request', () => {
  it.each(CASES)('is for $label as a person, whatever they hold (#319)', ({ name, actor }) => {
    expect(supportPolicy.raiseRequest(actor).allowed).toBe(name !== 'the system');
  });
});

describe('the incoming queue', () => {
  it.each(CASES)('is for $label only as an admin', ({ actor, holds }) => {
    expect(supportPolicy.workIncoming(actor, { holds }).allowed).toBe(holds.includes('ADMIN'));
  });
});

describe('the Settings tab', () => {
  it.each(CASES)('is for $label only as an admin (#318)', ({ actor, holds }) => {
    expect(supportPolicy.setUp(actor, { holds }).allowed).toBe(holds.includes('ADMIN'));
    expect(supportPolicy.setUp(actor, { holds }, '3').allowed).toBe(holds.includes('ADMIN'));
  });

  it('tells anybody refused, a System Administrator included, who keeps the lists', () => {
    const decision = supportPolicy.setUp(
      signedInAs('7', { roles: ['EMPLOYEE', 'SYS_ADMIN'], isManager: false }),
      { holds: ['AGENT'] },
    );

    expect(decision.told).toBe(
      'Request types, priorities and their settings are kept by a support admin. Ask one of them.',
    );
  });
});
