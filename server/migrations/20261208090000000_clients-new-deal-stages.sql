-- Up Migration

-- The stages a deal goes through, as the BD team works them (the user, 8 December 2026, over SRS
-- CLI 18 to CLI 25 and TDD 5):
--
--   Discovery, Qualification, Proposal, Demo, Negotiation, POC (where there is one), Close,
--   Implementation, Follow up.
--
-- What changed, beside the names:
--   * **The POC comes before the contract.** It starts as the deal is moved to POC, and not by
--     signing, which #285 had. A deal with a POC closes only by its POC converting.
--   * **Close is the contract signed, and the win.** It was won at Live, because a POC ran after
--     the signing and could still fail. Nothing can fail after Close now.
--   * **A won deal goes on moving**, to Implementation and to Follow up, and only forward.
--     Everything else about it is kept as it ended (CLI 55).
--
-- The stage history is never changed, so a past move keeps the name its stage had then: Contract
-- signed and Live are still known there, and no deal stands at either.

-- ------------------------------------------------------------ what held the old ladder

/* A deal with a POC no longer passes through a signing. */
DROP TRIGGER clients_opportunity_signing_starts_its_poc ON clients_opportunity;
DROP FUNCTION clients_opportunity_signing_starts_its_poc();

ALTER TABLE clients_opportunity
    DROP CONSTRAINT clients_opportunity_stage_known,
    DROP CONSTRAINT clients_opportunity_won_is_live,
    DROP CONSTRAINT clients_opportunity_poc_decided,
    DROP CONSTRAINT clients_opportunity_lost_shape,
    DROP CONSTRAINT clients_opportunity_in_a_poc_once_signed;

ALTER TABLE clients_stage_change
    DROP CONSTRAINT clients_stage_change_won_is_live,
    DROP CONSTRAINT clients_stage_change_lost_before_poc;

/* Where a stage stands on the ladder, as a number to compare. The two that are gone keep a place,
   for the history: Contract signed came before POC, and Live after it. */
CREATE OR REPLACE FUNCTION clients_stage_rank(stage TEXT) RETURNS INTEGER
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT array_position(
        ARRAY['DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'DEMO', 'NEGOTIATION',
              'CONTRACT_SIGNED', 'POC', 'LIVE', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'],
        stage)
$$;

-- -------------------------------------------------------------- deals at a stage that is gone

SELECT set_config('lms.audit.actor', 'migration: deals moved to the new stages', true);

/* The history says where each won deal went, put down to its owner. */
INSERT INTO clients_stage_change
    (opportunity_id, from_stage, to_stage, to_outcome, note, changed_by)
SELECT id, stage, CASE stage WHEN 'LIVE' THEN 'FOLLOW_UP' ELSE 'CLOSE' END, 'WON',
       'The stages were changed, and this deal was moved to the one it now stands at.', owner_id
  FROM clients_opportunity
 WHERE stage = 'LIVE' OR (stage = 'CONTRACT_SIGNED' AND outcome = 'OPEN');

ALTER TABLE clients_opportunity
    DISABLE TRIGGER clients_opportunity_ended_is_fixed,
    DISABLE TRIGGER clients_opportunity_keeps_to_the_ladder;

/* Signed with no POC: closed, and so won, the day it was signed. */
UPDATE clients_opportunity o
   SET stage = 'CLOSE',
       outcome = 'WON',
       ended_on = coalesce((SELECT timezone('UTC', max(s.changed_at))::date
                              FROM clients_stage_change s
                             WHERE s.opportunity_id = o.id AND s.to_stage = 'CONTRACT_SIGNED'),
                           timezone('UTC', now())::date)
 WHERE stage = 'CONTRACT_SIGNED' AND outcome = 'OPEN';

/* Live: implemented, and in use. */
UPDATE clients_opportunity SET stage = 'FOLLOW_UP' WHERE stage = 'LIVE';

/* Signed and then lost. A deal is not lost once closed, so the furthest it can say is
   Negotiation; its history says it was signed. */
UPDATE clients_opportunity SET stage = 'NEGOTIATION'
 WHERE stage = 'CONTRACT_SIGNED' AND outcome = 'LOST';

ALTER TABLE clients_opportunity
    ENABLE TRIGGER clients_opportunity_ended_is_fixed,
    ENABLE TRIGGER clients_opportunity_keeps_to_the_ladder;

-- --------------------------------------------------------------------------- the new ladder

ALTER TABLE clients_opportunity
    ADD CONSTRAINT clients_opportunity_stage_known
        CHECK (stage IN ('DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'DEMO', 'NEGOTIATION',
                         'POC', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP')),

    /* Won is closed, and closed is won. */
    ADD CONSTRAINT clients_opportunity_won_is_closed
        CHECK ((outcome = 'WON') = (stage IN ('CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'))),

    /* Nobody passes Negotiation without saying whether there is a POC (CLI 19). */
    ADD CONSTRAINT clients_opportunity_poc_decided
        CHECK (has_poc IS NOT NULL
               OR stage IN ('DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'DEMO', 'NEGOTIATION')),

    /* Lost before any POC starts, and never once closed (CLI 51). */
    ADD CONSTRAINT clients_opportunity_lost_shape
        CHECK (outcome <> 'LOST'
               OR (stage NOT IN ('POC', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP')
                   AND reason_id IS NOT NULL)),

    /* No deal names a POC before it starts. A won one keeps the POC that converted it, as an
       exited one keeps the POC it was exited from. */
    ADD CONSTRAINT clients_opportunity_in_a_poc_once_started
        CHECK (poc_id IS NULL OR stage IN ('POC', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'));

ALTER TABLE clients_stage_change
    ADD CONSTRAINT clients_stage_change_won_is_closed
        CHECK ((to_outcome = 'WON')
               = (to_stage IN ('LIVE', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'))),
    ADD CONSTRAINT clients_stage_change_lost_before_poc
        CHECK (to_outcome <> 'LOST'
               OR to_stage NOT IN ('POC', 'LIVE', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP'));

/* The moves a CHECK cannot see. */
CREATE OR REPLACE FUNCTION clients_opportunity_keeps_to_the_ladder() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    in_poc CONSTANT INTEGER := clients_stage_rank('POC');
    closed CONSTANT INTEGER := clients_stage_rank('CLOSE');
BEGIN
    /* CLI 12. Every deal starts at Discovery, open. The workbook import too: it opens each deal
       and then moves it, so its history says how it got there. */
    IF TG_OP = 'INSERT' THEN
        IF NEW.stage <> 'DISCOVERY' OR NEW.outcome <> 'OPEN' THEN
            RAISE EXCEPTION 'A new deal starts at Discovery, open, and is moved on from there.'
                USING ERRCODE = 'check_violation',
                      CONSTRAINT = 'clients_opportunity_starts_at_discovery';
        END IF;

        RETURN NEW;
    END IF;

    /* CLI 19. Once its POC has started, or it has closed, whether there is a POC is settled. */
    IF NEW.has_poc IS DISTINCT FROM OLD.has_poc
       AND clients_stage_rank(OLD.stage) >= in_poc THEN
        RAISE EXCEPTION 'The deal is in its POC or closed, so whether there is a POC is settled.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_poc_decision_fixed';
    END IF;

    /* CLI 21. From its POC onward a deal never moves back. */
    IF clients_stage_rank(NEW.stage) < clients_stage_rank(OLD.stage)
       AND clients_stage_rank(OLD.stage) >= in_poc THEN
        RAISE EXCEPTION 'The deal is in its POC or closed, so it does not move back.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_no_way_back';
    END IF;

    /* CLI 24. A deal with a POC closes from it, and never skips it. */
    IF NEW.stage = 'CLOSE' AND OLD.stage NOT IN ('POC', 'CLOSE') AND NEW.has_poc IS NOT FALSE THEN
        RAISE EXCEPTION 'A deal with a POC closes from its POC.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_closes_after_its_poc';
    END IF;

    /* Implementation and Follow up come after Close, which is where it is won. */
    IF clients_stage_rank(NEW.stage) > closed AND clients_stage_rank(OLD.stage) < closed THEN
        RAISE EXCEPTION 'A deal is implemented and followed up once it has closed.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_closes_first';
    END IF;

    RETURN NEW;
END
$$;

/* A deal that is won, lost or exited is kept as it ended (CLI 55) and never reopened (CLI 56), but
   for one thing: a won deal goes on through Implementation and Follow up. Its stage and nothing
   else, and only forward, which the ladder above holds. */
CREATE OR REPLACE FUNCTION clients_opportunity_ended_is_fixed() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.outcome = 'WON' AND NEW.stage <> OLD.stage
       AND to_jsonb(NEW) - 'stage' = to_jsonb(OLD) - 'stage' THEN
        RETURN NEW;
    END IF;

    IF OLD.outcome <> 'OPEN' THEN
        RAISE EXCEPTION 'This deal has ended, so it is kept as it ended and is not changed.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_ended_is_fixed';
    END IF;

    RETURN NEW;
END
$$;

/* Somebody's won deals, and everybody's, which a pipeline lists under Won. */
CREATE INDEX idx_clients_opportunity_won ON clients_opportunity (owner_id) WHERE outcome = 'WON';

-- Down Migration

DROP INDEX IF EXISTS idx_clients_opportunity_won;

ALTER TABLE clients_opportunity
    DROP CONSTRAINT clients_opportunity_stage_known,
    DROP CONSTRAINT clients_opportunity_won_is_closed,
    DROP CONSTRAINT clients_opportunity_poc_decided,
    DROP CONSTRAINT clients_opportunity_lost_shape,
    DROP CONSTRAINT clients_opportunity_in_a_poc_once_started;

ALTER TABLE clients_stage_change
    DROP CONSTRAINT clients_stage_change_won_is_closed,
    DROP CONSTRAINT clients_stage_change_lost_before_poc;

SELECT set_config('lms.audit.actor', 'migration: deals moved back to the old stages', true);

/* Everything won was Live, and there was no Demo. The history too, since the old ladder does not
   know the new names. */
ALTER TABLE clients_opportunity
    DISABLE TRIGGER clients_opportunity_ended_is_fixed,
    DISABLE TRIGGER clients_opportunity_keeps_to_the_ladder;
ALTER TABLE clients_stage_change DISABLE TRIGGER clients_stage_change_is_never_changed;

UPDATE clients_opportunity SET stage = 'LIVE'
 WHERE stage IN ('CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP');
UPDATE clients_opportunity SET stage = 'PROPOSAL' WHERE stage = 'DEMO';
/* Both ends of a move at once, or it would look for a moment like a move back with no note. */
UPDATE clients_stage_change
   SET from_stage = CASE WHEN from_stage IN ('CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP') THEN 'LIVE'
                         WHEN from_stage = 'DEMO' THEN 'PROPOSAL'
                         ELSE from_stage END,
       to_stage = CASE WHEN to_stage IN ('CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP') THEN 'LIVE'
                       WHEN to_stage = 'DEMO' THEN 'PROPOSAL'
                       ELSE to_stage END
 WHERE from_stage IN ('DEMO', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP')
    OR to_stage IN ('DEMO', 'CLOSE', 'IMPLEMENTATION', 'FOLLOW_UP');

ALTER TABLE clients_stage_change ENABLE TRIGGER clients_stage_change_is_never_changed;
ALTER TABLE clients_opportunity
    ENABLE TRIGGER clients_opportunity_ended_is_fixed,
    ENABLE TRIGGER clients_opportunity_keeps_to_the_ladder;

CREATE OR REPLACE FUNCTION clients_stage_rank(stage TEXT) RETURNS INTEGER
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT array_position(
        ARRAY['DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'NEGOTIATION',
              'CONTRACT_SIGNED', 'POC', 'LIVE'],
        stage)
$$;

ALTER TABLE clients_opportunity
    ADD CONSTRAINT clients_opportunity_stage_known
        CHECK (stage IN ('DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'NEGOTIATION',
                         'CONTRACT_SIGNED', 'POC', 'LIVE')),
    ADD CONSTRAINT clients_opportunity_won_is_live
        CHECK ((outcome = 'WON') = (stage = 'LIVE')),
    ADD CONSTRAINT clients_opportunity_poc_decided
        CHECK (has_poc IS NOT NULL
               OR stage IN ('DISCOVERY', 'QUALIFICATION', 'PROPOSAL', 'NEGOTIATION')),
    ADD CONSTRAINT clients_opportunity_lost_shape
        CHECK (outcome <> 'LOST' OR (stage NOT IN ('POC', 'LIVE') AND reason_id IS NOT NULL)),
    ADD CONSTRAINT clients_opportunity_in_a_poc_once_signed
        CHECK (poc_id IS NULL OR stage IN ('CONTRACT_SIGNED', 'POC', 'LIVE'));

ALTER TABLE clients_stage_change
    ADD CONSTRAINT clients_stage_change_won_is_live
        CHECK ((to_outcome = 'WON') = (to_stage = 'LIVE')),
    ADD CONSTRAINT clients_stage_change_lost_before_poc
        CHECK (to_outcome <> 'LOST' OR to_stage NOT IN ('POC', 'LIVE'));

CREATE OR REPLACE FUNCTION clients_opportunity_keeps_to_the_ladder() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    signed CONSTANT INTEGER := clients_stage_rank('CONTRACT_SIGNED');
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.stage <> 'DISCOVERY' OR NEW.outcome <> 'OPEN' THEN
            RAISE EXCEPTION 'A new deal starts at Discovery, open, and is moved on from there.'
                USING ERRCODE = 'check_violation',
                      CONSTRAINT = 'clients_opportunity_starts_at_discovery';
        END IF;

        RETURN NEW;
    END IF;

    IF NEW.has_poc IS DISTINCT FROM OLD.has_poc
       AND clients_stage_rank(OLD.stage) >= signed THEN
        RAISE EXCEPTION 'The contract is signed, so whether there is a POC is settled.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_poc_decision_fixed';
    END IF;

    IF clients_stage_rank(NEW.stage) < clients_stage_rank(OLD.stage)
       AND clients_stage_rank(OLD.stage) >= signed THEN
        RAISE EXCEPTION 'The contract is signed, so the deal does not move back.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_no_way_back';
    END IF;

    IF NEW.stage = 'POC' AND OLD.stage <> 'POC' AND OLD.stage <> 'CONTRACT_SIGNED' THEN
        RAISE EXCEPTION 'A deal enters its POC once the contract is signed, and not before.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_poc_after_signing';
    END IF;

    IF NEW.stage = 'LIVE' AND OLD.stage <> 'LIVE'
       AND NOT ((OLD.stage = 'CONTRACT_SIGNED' AND OLD.has_poc IS FALSE) OR OLD.stage = 'POC') THEN
        RAISE EXCEPTION 'A deal goes live from Contract signed with no POC, or from its POC.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_live_after_signing';
    END IF;

    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION clients_opportunity_ended_is_fixed() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.outcome <> 'OPEN' THEN
        RAISE EXCEPTION 'This deal has ended, so it is kept as it ended and is not changed.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_ended_is_fixed';
    END IF;

    RETURN NEW;
END
$$;

CREATE FUNCTION clients_opportunity_signing_starts_its_poc() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM clients_opportunity
         WHERE id = NEW.id AND stage = 'CONTRACT_SIGNED' AND has_poc
    ) THEN
        RAISE EXCEPTION 'A deal with a POC goes into its POC when its contract is signed.'
            USING ERRCODE = 'check_violation',
                  CONSTRAINT = 'clients_opportunity_signing_starts_its_poc';
    END IF;

    RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER clients_opportunity_signing_starts_its_poc
    AFTER INSERT OR UPDATE OF stage, has_poc ON clients_opportunity
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (NEW.stage = 'CONTRACT_SIGNED')
    EXECUTE FUNCTION clients_opportunity_signing_starts_its_poc();
