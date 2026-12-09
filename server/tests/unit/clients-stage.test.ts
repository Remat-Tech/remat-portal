import { describe, expect, it } from 'vitest';
import {
  type DealOnTheLadder,
  isClosed,
  isPocSettled,
  outcomeAt,
  readStageMove,
  refusalOfMove,
  type Stage,
  STAGES,
} from '../../src/apps/clients/stage.js';
import { problemFor } from '../../src/core/http/problems.js';

/**
 * The rules for moving a deal by hand. #278, Clients SRS CLI 18 to CLI 25, TDD 5. Pure; the
 * database holds the same ladder (clients-schema.test.ts), and the API test drives both.
 */

function at(
  stage: Stage,
  hasPoc: boolean | null = null,
  openCriteria: readonly string[] = [],
  openGates: readonly string[] = [],
): DealOnTheLadder {
  return {
    stage,
    hasPoc,
    outcome: 'OPEN',
    product: { name: 'CreditStudio' },
    openCriteria,
    openGates,
  };
}

/** The name of what refuses a move, or null where it may be made. */
function refusal(deal: DealOnTheLadder, toStage: Stage, note: string | null = null) {
  return refusalOfMove(deal, { toStage, note })?.name ?? null;
}

describe('the ladder', () => {
  /* The user, 8 December 2026. */
  it('is the stages the BD team works, in order', () => {
    expect(STAGES).toEqual([
      'DISCOVERY',
      'QUALIFICATION',
      'PROPOSAL',
      'DEMO',
      'NEGOTIATION',
      'POC',
      'CLOSE',
      'IMPLEMENTATION',
      'FOLLOW_UP',
    ]);
  });

  it('wins a deal at Close, and keeps it won after', () => {
    const won = ['CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'];

    expect(STAGES.filter((stage) => outcomeAt(stage) === 'WON')).toEqual(won);
    expect(STAGES.filter(isClosed)).toEqual(won);
  });

  /* CLI 19. */
  it('settles whether there is a POC once it starts', () => {
    expect(STAGES.filter(isPocSettled)).toEqual(['POC', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP']);
  });
});

describe('moving a deal by hand', () => {
  /* CLI 20. */
  it('goes forward by one stage or several, up to Negotiation, with no POC answer', () => {
    for (const to of ['QUALIFICATION', 'PROPOSAL', 'DEMO', 'NEGOTIATION'] as const) {
      expect(refusal(at('DISCOVERY'), to)).toBeNull();
    }
  });

  /* CLI 19. */
  it('needs the POC question answered to reach POC or Close', () => {
    expect(refusal(at('NEGOTIATION'), 'POC')).toBe('PocDecisionRequired');
    expect(refusal(at('DISCOVERY'), 'CLOSE')).toBe('PocDecisionRequired');
    expect(refusal(at('NEGOTIATION', false), 'CLOSE')).toBeNull();
    expect(refusal(at('DISCOVERY', true), 'POC')).toBeNull();
  });

  /* CLI 21. */
  it('goes back before its POC or Close only with a note', () => {
    expect(refusal(at('NEGOTIATION'), 'DISCOVERY')).toBe('MovingBackNeedsANote');
    expect(refusal(at('NEGOTIATION'), 'DISCOVERY', 'Their CFO left')).toBeNull();
  });

  /* CLI 21, AC L06. */
  it('never goes back once closed, note or no note', () => {
    expect(refusal(at('CLOSE', false), 'PROPOSAL', 'Legal')).toBe('ClosedIsFinal');
    expect(refusal(at('FOLLOW_UP', true), 'IMPLEMENTATION', 'Oops')).toBe('ClosedIsFinal');
  });

  it('goes to Implementation and Follow up only once closed, its checklist asked no more', () => {
    expect(refusal(at('NEGOTIATION', false), 'IMPLEMENTATION')).toBe('ClosesFirst');
    expect(refusal(at('DISCOVERY'), 'FOLLOW_UP')).toBe('ClosesFirst');
    expect(refusal(at('CLOSE', false, ['Open'], ['Open']), 'IMPLEMENTATION')).toBeNull();
    expect(refusal(at('CLOSE', true), 'FOLLOW_UP')).toBeNull();
    expect(refusal(at('IMPLEMENTATION', true), 'FOLLOW_UP')).toBeNull();
  });

  /* CLI 24, AC L05. */
  it('never closes a deal with a POC, or takes one out of its POC', () => {
    expect(refusal(at('NEGOTIATION', true), 'CLOSE')).toBe('PocDecides');
    expect(refusal(at('POC', true), 'CLOSE')).toBe('PocDecides');
    expect(refusal(at('POC', true), 'NEGOTIATION', 'Back')).toBe('PocDecides');
  });

  it('takes no deal without a POC to POC', () => {
    expect(refusal(at('NEGOTIATION', false), 'POC')).toBe('HasNoPoc');
  });

  it('is refused to where the deal is already', () => {
    expect(refusal(at('PROPOSAL'), 'PROPOSAL', 'again')).toBe('AlreadyAtStage');
  });

  /* CLI 22, CLI 43, CLI 44, #284. */
  describe('past the qualification criteria', () => {
    const open = ['Point person identified', 'Finance or procurement contact identified'];

    it('goes to Negotiation or beyond only with none open, and names those that are', () => {
      expect(refusal(at('PROPOSAL', null, open), 'QUALIFICATION', 'back')).toBeNull();
      expect(refusal(at('QUALIFICATION', null, open), 'PROPOSAL')).toBeNull();
      expect(refusal(at('PROPOSAL', null, open), 'NEGOTIATION')).toBe('GateOpen');
      expect(refusal(at('PROPOSAL', null, open), 'DEMO')).toBeNull();
      expect(refusal(at('PROPOSAL', false, open), 'CLOSE')).toBe('GateOpen');

      expect(
        refusalOfMove(at('PROPOSAL', null, open), { toStage: 'NEGOTIATION', note: null }),
      ).toMatchObject({
        message:
          'The CreditStudio deal goes to Negotiation once its qualification criteria are ' +
          'ticked. Still to tick: Point person identified; Finance or procurement contact ' +
          'identified.',
        field: 'toStage',
      });
    });

    /* The user, 24 November 2026: unticked after the gate, the next move waits for it. */
    it('holds every forward move after Negotiation too', () => {
      expect(refusal(at('NEGOTIATION', false, open), 'CLOSE')).toBe('GateOpen');
      expect(refusal(at('NEGOTIATION', true, open), 'POC')).toBe('GateOpen');
      expect(refusal(at('NEGOTIATION', false, open), 'PROPOSAL', 'Rethinking')).toBeNull();
    });

    /* The user, 24 November 2026: at Discovery there is no checklist to tick yet. */
    it('tells a deal skipping Qualification from Discovery to go there first', () => {
      expect(
        refusalOfMove(at('DISCOVERY', null, open), { toStage: 'NEGOTIATION', note: null })?.message,
      ).toMatch(/Move it to Qualification first, which gives it its checklist to tick\.$/);
    });

    /* CLI 43: no checklist, so nothing open. */
    it('passes a deal with nothing open', () => {
      expect(refusal(at('DISCOVERY'), 'NEGOTIATION')).toBeNull();
    });

    it('is a 409 naming the stage, so the screen can say it beside the choice', () => {
      expect(
        problemFor(
          refusalOfMove(at('PROPOSAL', null, open), { toStage: 'NEGOTIATION', note: null }),
        ).status,
      ).toBe(409);
    });
  });

  /* CLI 23, #284: moving a deal to POC starts it, so its gates come first. */
  describe('past the pre-POC gates', () => {
    const gates = ['Metrics agreed', 'User list final'];

    it('starts its POC only with none open, and names those that are', () => {
      expect(refusal(at('NEGOTIATION', true, [], gates), 'POC')).toBe('GateOpen');
      expect(
        refusalOfMove(at('NEGOTIATION', true, [], gates), {
          toStage: 'POC',
          note: null,
        })?.message,
      ).toBe(
        'The CreditStudio deal goes to POC once its pre-POC gates are ticked. Still to tick: ' +
          'Metrics agreed; User list final.',
      );
      expect(refusal(at('NEGOTIATION', true), 'POC')).toBeNull();
    });

    it('asks nothing of a deal without a POC, nor holds any stage before POC', () => {
      expect(refusal(at('NEGOTIATION', false, [], gates), 'CLOSE')).toBeNull();
      expect(refusal(at('PROPOSAL', true, [], gates), 'NEGOTIATION')).toBeNull();
    });

    /* The user, 24 November 2026: one refusal naming both, so everything is seen at once. */
    it('names the criteria and the gates together where both are open', () => {
      expect(
        refusalOfMove(at('NEGOTIATION', true, ['Point person identified'], gates), {
          toStage: 'POC',
          note: null,
        }),
      ).toMatchObject({
        name: 'GateOpen',
        message:
          'The CreditStudio deal goes to POC once its qualification criteria and ' +
          'pre-POC gates are ticked. Criteria still to tick: Point person identified. Gates still ' +
          'to tick: Metrics agreed; User list final.',
        criteria: ['Point person identified'],
        gates,
      });
    });
  });

  /* Each is a refusal the person can act on, not a fault (problems.ts). */
  it('answers each refusal with a status and a sentence, never a five hundred', () => {
    const cases: [DealOnTheLadder, Stage, number][] = [
      [at('PROPOSAL'), 'PROPOSAL', 409],
      [at('CLOSE', false), 'PROPOSAL', 409],
      [at('PROPOSAL'), 'DISCOVERY', 400],
      [at('NEGOTIATION'), 'CLOSE', 409],
      [at('NEGOTIATION', false), 'POC', 409],
      [at('NEGOTIATION', true), 'CLOSE', 409],
      [at('NEGOTIATION', false), 'FOLLOW_UP', 409],
    ];

    for (const [deal, to, status] of cases) {
      const error = refusalOfMove(deal, { toStage: to, note: null });
      expect(error).not.toBeNull();
      expect(problemFor(error).status).toBe(status);
    }
  });
});

describe('reading a move', () => {
  it('takes a stage, and a note trimmed, or none where it is blank', () => {
    expect(readStageMove({ toStage: 'PROPOSAL', note: '  Sent  ' })).toEqual({
      toStage: 'PROPOSAL',
      note: 'Sent',
    });
    expect(readStageMove({ toStage: 'PROPOSAL', note: '   ' })).toEqual({
      toStage: 'PROPOSAL',
      note: null,
    });
    expect(readStageMove({ toStage: 'PROPOSAL' }).note).toBeNull();
  });

  it('refuses a stage there is not, and a note that is not text or too long', () => {
    for (const [body, field] of [
      [{ toStage: 'Proposal' }, 'toStage'],
      /* Gone since 8 December 2026. */
      [{ toStage: 'CONTRACT_SIGNED' }, 'toStage'],
      [null, 'toStage'],
      [{ toStage: 'PROPOSAL', note: 3 }, 'note'],
      [{ toStage: 'PROPOSAL', note: 'x'.repeat(2001) }, 'note'],
    ] as const) {
      expect(() => readStageMove(body)).toThrow(expect.objectContaining({ field }));
      try {
        readStageMove(body);
      } catch (error) {
        expect(problemFor(error).status).toBe(400);
      }
    }
  });
});
