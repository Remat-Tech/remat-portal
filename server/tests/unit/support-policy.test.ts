import { describe, expect, it } from 'vitest';
import { type Actor, signedInAs, theSystem } from '../../src/core/auth/actor.js';
import { Guard } from '../../src/core/auth/policy.js';
import { visibleApps } from '../../src/core/portal/app-visibility.js';
import { messagesShownTo, readingAs, supportPolicy } from '../../src/apps/support/policy.js';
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

describe('my requests', () => {
  it.each(CASES)('is for $label as a person, whatever they hold (#321)', ({ name, actor }) => {
    expect(supportPolicy.seeOwnRequests(actor).allowed).toBe(name !== 'the system');
  });

  it('shows internal notes to its agent and an admin, never to the requester (SUP 68)', () => {
    expect(messagesShownTo('REQUESTER')).toEqual(['PUBLIC']);
    expect(messagesShownTo('AGENT')).toEqual(['PUBLIC', 'INTERNAL']);
    expect(messagesShownTo('ADMIN')).toEqual(['PUBLIC', 'INTERNAL']);
  });
});

describe('one request, opened by its number and replied on (#320, #322)', () => {
  const NUMBER = 'SUP-2026-000001';
  /* The askers are employee 7. */
  const THEIRS = { requesterId: '7', agentId: '9' };
  const ASSIGNED_TO_THEM = { requesterId: '8', agentId: '7' };
  const SOMEBODY_ELSES = { requesterId: '8', agentId: '9' };
  const NOBODYS_YET = { requesterId: '8', agentId: null };

  it.each(CASES)('is for $label as its requester, its agent or an admin', (one) => {
    const { name, actor, holds } = one;
    const person = name !== 'the system';
    const admin = holds.includes('ADMIN');

    for (const ask of [supportPolicy.seeRequest, supportPolicy.replyTo]) {
      const may = (parties: typeof SOMEBODY_ELSES | typeof NOBODYS_YET | null) =>
        ask(actor, { holds }, NUMBER, parties).allowed;

      expect(may(THEIRS)).toBe(person);
      expect(may(ASSIGNED_TO_THEM)).toBe(person && (admin || holds.includes('AGENT')));
      expect(may(SOMEBODY_ELSES)).toBe(person && admin);
      expect(may(NOBODYS_YET)).toBe(person && admin);
      expect(may(null)).toBe(false);
    }
  });

  it.each(CASES)('takes a note from $label as its agent or an admin only (#323)', (one) => {
    const { name, actor, holds } = one;
    const person = name !== 'the system';
    const admin = holds.includes('ADMIN');
    const may = (parties: typeof SOMEBODY_ELSES | null) =>
      supportPolicy.addNote(actor, { holds }, NUMBER, parties);

    /* Never on their own request, admin or not, and nothing said about why. */
    expect(may(THEIRS).allowed).toBe(false);
    expect(may(THEIRS).told).toBeNull();
    expect(may(ASSIGNED_TO_THEM).allowed).toBe(person && (admin || holds.includes('AGENT')));
    expect(may(SOMEBODY_ELSES).allowed).toBe(person && admin);
    expect(may(null).allowed).toBe(false);
  });

  it('is read by its requester as the requester, whatever they hold (SUP 39)', () => {
    const somebody = signedInAs('7', { roles: ['EMPLOYEE'], isManager: false });

    for (const holds of HOLDINGS) {
      expect(readingAs(somebody, { holds }, THEIRS)).toBe('REQUESTER');
    }
    expect(readingAs(somebody, { holds: ['ADMIN', 'AGENT'] }, ASSIGNED_TO_THEM)).toBe('AGENT');
    expect(readingAs(somebody, { holds: ['ADMIN', 'AGENT'] }, SOMEBODY_ELSES)).toBe('ADMIN');
  });

  it('says nothing to anybody refused, so somebody else’s answers as nobody’s (SUP 65)', () => {
    const somebody = signedInAs('7', { roles: ['EMPLOYEE'], isManager: false });

    for (const ask of [supportPolicy.seeRequest, supportPolicy.replyTo]) {
      expect(ask(somebody, { holds: [] }, NUMBER, SOMEBODY_ELSES).told).toBeNull();
      expect(ask(somebody, { holds: [] }, NUMBER, null).told).toBeNull();
    }
  });
});

describe('a file on a request (#324, SUP 69)', () => {
  const on = (visibility: 'PUBLIC' | 'INTERNAL', requesterId: string, agentId: string | null) => ({
    requesterId,
    agentId,
    visibility,
  });

  it.each(CASES)('is for $label where what it is on is', (one) => {
    const { name, actor, holds } = one;
    const person = name !== 'the system';
    const admin = holds.includes('ADMIN');
    const agent = holds.includes('AGENT');
    const may = (file: ReturnType<typeof on> | null) => {
      const decision = supportPolicy.openFile(actor, { holds }, '3', file);
      /* Whoever is refused is told nothing about why, or that it is there. */
      expect(decision.told).toBeNull();
      return decision.allowed;
    };

    expect(may(on('PUBLIC', '7', '9'))).toBe(person);
    expect(may(on('PUBLIC', '8', '7'))).toBe(person && (admin || agent));
    expect(may(on('PUBLIC', '8', '9'))).toBe(person && admin);

    /* One on an internal note is no more its requester's than the note is (SUP 39, TDD 15). */
    expect(may(on('INTERNAL', '7', '9'))).toBe(false);
    expect(may(on('INTERNAL', '8', '7'))).toBe(person && (admin || agent));
    expect(may(on('INTERNAL', '8', null))).toBe(person && admin);
    expect(may(null)).toBe(false);
  });
});

describe('the incoming queue', () => {
  it.each(CASES)('is for $label only as an admin', ({ actor, holds }) => {
    expect(supportPolicy.workIncoming(actor, { holds }).allowed).toBe(holds.includes('ADMIN'));
  });
});

describe('my queue (#327)', () => {
  it.each(CASES)('is for $label only as an agent', ({ actor, holds }) => {
    expect(supportPolicy.workOwnQueue(actor, { holds }).allowed).toBe(
      actor.employeeId !== null && holds.includes('AGENT'),
    );
  });
});

describe('routing a request (#326)', () => {
  it.each(CASES)('is for $label only as an admin', ({ actor, holds }) => {
    const may = (requesterId: string, agentId: string | null) =>
      supportPolicy.route(actor, { holds }, 'SUP-2026-000001', { requesterId, agentId }).allowed;
    const admin = actor.employeeId !== null && holds.includes('ADMIN');

    /* Somebody else's, their own, and one they are already the agent of. */
    expect(may('8', null)).toBe(admin);
    expect(may('7', null)).toBe(admin);
    expect(may('8', '7')).toBe(admin);
  });

  it('is refused without a word, for a number that is nobody’s as for one that is', () => {
    const agent = signedInAs('7', { roles: ['EMPLOYEE'], isManager: false });

    for (const decision of [
      supportPolicy.route(agent, { holds: ['AGENT'] }, 'SUP-2026-000001', null),
      supportPolicy.route(agent, { holds: ['ADMIN'] }, 'SUP-2026-000001', null),
      supportPolicy.route(agent, { holds: ['AGENT'] }, 'SUP-2026-000001', {
        requesterId: '8',
        agentId: '7',
      }),
    ]) {
      expect(decision.allowed).toBe(false);
      expect(decision.told).toBeNull();
    }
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

describe('moving a request on, and its history (#328)', () => {
  it.each(CASES)(
    'is for $label only as its agent or an admin, never its requester',
    ({ actor, holds }) => {
      for (const action of ['moveRequest', 'seeHistory'] as const) {
        const may = (requesterId: string, agentId: string | null) =>
          supportPolicy[action](actor, { holds }, 'SUP-2026-000001', { requesterId, agentId })
            .allowed;
        const person = actor.employeeId !== null;

        /* Somebody else's and not theirs to work; one they are the agent of; their own. */
        expect(may('8', null)).toBe(person && holds.includes('ADMIN'));
        expect(may('8', '7')).toBe(person && (holds.includes('AGENT') || holds.includes('ADMIN')));
        expect(may('7', null)).toBe(false);
        expect(may('7', '9')).toBe(false);
      }
    },
  );

  it('is refused without a word, for a number that is nobody’s as for one that is', () => {
    const asker = signedInAs('7', { roles: ['EMPLOYEE'], isManager: false });

    for (const action of ['moveRequest', 'seeHistory'] as const) {
      for (const decision of [
        supportPolicy[action](asker, { holds: ['ADMIN'] }, 'SUP-2026-000001', null),
        supportPolicy[action](asker, { holds: ['AGENT'] }, 'SUP-2026-000001', {
          requesterId: '8',
          agentId: '9',
        }),
        supportPolicy[action](asker, { holds: ['ADMIN'] }, 'SUP-2026-000001', {
          requesterId: '7',
          agentId: null,
        }),
      ]) {
        expect(decision.allowed).toBe(false);
        expect(decision.told).toBeNull();
      }
    }
  });
});

describe('all requests (#329)', () => {
  it.each(CASES)('is for $label only as an admin', ({ actor, holds }) => {
    expect(supportPolicy.seeAllRequests(actor, { holds }).allowed).toBe(
      actor.employeeId !== null && holds.includes('ADMIN'),
    );
    expect(supportPolicy.seeAllRequests(actor, { holds }).told).toBeNull();
  });
});
