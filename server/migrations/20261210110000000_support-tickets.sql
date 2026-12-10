-- Up Migration

-- Requests, and the history of every move they make. #316, Support TDD 4.2, 4.3, 4.6, 5 and 14
-- (migration 3), SRS SUP 06, SUP 11, SUP 13, SUP 16 to SUP 22, SUP 70, SUP 71.
--
-- The rules a request obeys are here rather than in the services (TDD principle 6), so that the
-- services, a script and somebody at a psql prompt all meet the same ones: which status follows
-- which, what each status needs, who may be assigned, and that nothing is ever deleted.

-- ------------------------------------------------------------------------------ requests

CREATE TABLE support_ticket (
    id                    BIGSERIAL PRIMARY KEY,
    /* SUP-2026-000123, given by support_ticket_numbered below. Whatever an insert says is
       replaced. */
    number                VARCHAR(20) NOT NULL UNIQUE,
    requester_id          BIGINT NOT NULL REFERENCES employee(id),
    /* Copied when it is raised and kept, even after the requester moves (SUP 03). */
    requester_department  VARCHAR(120),
    request_type_id       BIGINT NOT NULL REFERENCES support_request_type(id),
    title                 VARCHAR(160) NOT NULL,
    description           TEXT NOT NULL,
    /* What the requester chose, if anything. Kept unchanged (SUP 14). */
    priority_suggested    VARCHAR(10) REFERENCES support_priority(code),
    /* Low until the admin confirms one, where the requester suggested none (#316). */
    priority              VARCHAR(10) NOT NULL DEFAULT 'LOW' REFERENCES support_priority(code),
    priority_confirmed    BOOLEAN NOT NULL DEFAULT false,
    status                VARCHAR(20) NOT NULL DEFAULT 'NEW'
        CHECK (status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_EMPLOYEE',
                          'ON_HOLD', 'RESOLVED', 'CLOSED')),
    assigned_agent_id     BIGINT REFERENCES employee(id),
    /* Handed back by its agent, or by their leaving (SUP 23, SUP 66). */
    returned              BOOLEAN NOT NULL DEFAULT false,
    on_hold_reason        TEXT,
    resolution            TEXT,
    resolved_by           BIGINT REFERENCES employee(id),
    resolved_as           VARCHAR(5) CHECK (resolved_as IN ('AGENT', 'ADMIN')),
    resolved_at           TIMESTAMPTZ,
    closed_at             TIMESTAMPTZ,
    closed_by_kind        VARCHAR(8) CHECK (closed_by_kind IN ('EMPLOYEE', 'SYSTEM', 'ADMIN')),
    duplicate_of          BIGINT REFERENCES support_ticket(id),
    reopen_count          SMALLINT NOT NULL DEFAULT 0,
    /* Bumped by support_ticket_versioned on every change, for the STALE check (SUP 22). */
    version               INTEGER NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT t_number_shape CHECK (number ~ '^SUP-[0-9]{4}-[0-9]{6}$'),

    /* New is nobody's; every open status after it is somebody's. Resolved and Closed keep
       whoever had it, or nobody where the admin resolved it straight from New (SUP 27). */
    CONSTRAINT t_new_unassigned CHECK ((status = 'NEW') = (assigned_agent_id IS NULL)
                                       OR status IN ('RESOLVED', 'CLOSED')),
    /* SUP 13. Assigning confirms the priority, so nobody holds a request without one. */
    CONSTRAINT t_assigned_confirmed CHECK (assigned_agent_id IS NULL OR priority_confirmed),
    /* SUP 19. */
    CONSTRAINT t_hold_reason CHECK (status <> 'ON_HOLD' OR on_hold_reason IS NOT NULL),
    /* SUP 20, SUP 28. */
    CONSTRAINT t_resolved_shape CHECK (status NOT IN ('RESOLVED', 'CLOSED')
                                       OR (resolution IS NOT NULL AND resolved_by IS NOT NULL
                                           AND resolved_as IS NOT NULL AND resolved_at IS NOT NULL)),
    CONSTRAINT t_closed_shape CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
    /* SUP 16. */
    CONSTRAINT t_not_own CHECK (assigned_agent_id IS NULL OR assigned_agent_id <> requester_id),
    CONSTRAINT t_dup_not_self CHECK (duplicate_of IS NULL OR duplicate_of <> id)
);

/* The incoming queue (TDD 7). */
CREATE INDEX idx_support_ticket_queue ON support_ticket (status, created_at) WHERE status = 'NEW';
/* My queue, and each agent's open count for routing (TDD 7). */
CREATE INDEX idx_support_ticket_agent ON support_ticket (assigned_agent_id)
    WHERE status NOT IN ('RESOLVED', 'CLOSED');
/* My requests (TDD 7). */
CREATE INDEX idx_support_ticket_requester ON support_ticket (requester_id, created_at DESC);

/* Everything that changes as a request is worked. Never its number, its requester, what they
   wrote or what they suggested; never its version or updated_at, which the triggers keep. */
GRANT UPDATE (request_type_id, priority, priority_confirmed, status, assigned_agent_id, returned,
              on_hold_reason, resolution, resolved_by, resolved_as, resolved_at, closed_at,
              closed_by_kind, duplicate_of, reopen_count)
    ON support_ticket TO lms_app;

-- ---------------------------------------------------------------------- the number, SUP 06

/* The last number given in each year, so that numbering starts again at 000001 every January.
   A counter rather than a sequence: a sequence does not restart by itself, and one that is
   rolled back leaves a gap, where this row is rolled back with the request that took it. */
CREATE TABLE support_ticket_counter (
    year         SMALLINT PRIMARY KEY,
    last_number  INTEGER NOT NULL CHECK (last_number BETWEEN 1 AND 999999)
);

/* Kept by the trigger alone. */
REVOKE SELECT, INSERT ON support_ticket_counter FROM lms_app;

/* SECURITY DEFINER because lms_app holds nothing on the counter and must not: a number taken
   by hand is a number two requests could share. The year is the one the request was raised
   in, in UTC, which is Accra's time all year round. The upsert locks the year's row, so two
   requests raised at once take one number each. */
CREATE FUNCTION support_ticket_numbered() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    in_year  SMALLINT := extract(year FROM timezone('UTC', NEW.created_at));
    taken    INTEGER;
BEGIN
    INSERT INTO support_ticket_counter AS counter (year, last_number)
    VALUES (in_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = counter.last_number + 1
    RETURNING counter.last_number INTO taken;

    NEW.number := 'SUP-' || in_year || '-' || lpad(taken::text, 6, '0');

    RETURN NEW;
END
$$;

CREATE TRIGGER support_ticket_numbered
    BEFORE INSERT ON support_ticket
    FOR EACH ROW
    EXECUTE FUNCTION support_ticket_numbered();

-- ----------------------------------------------------------------- the status graph, SUP 18

/* Whether a request may go from one status to another: the table in SRS section 5, with TDD
   5's rule that a request with no agent reopens to New, which applies to a Closed one as well
   (#316). Who may make each move, and the reopen window, are the services' to check. */
CREATE FUNCTION support_move_allowed(from_status TEXT, to_status TEXT, has_agent BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE from_status
        WHEN 'NEW'                 THEN to_status IN ('ASSIGNED', 'RESOLVED')
        WHEN 'ASSIGNED'            THEN to_status IN ('IN_PROGRESS', 'NEW')
        WHEN 'IN_PROGRESS'         THEN to_status IN ('WAITING_ON_EMPLOYEE', 'ON_HOLD',
                                                      'RESOLVED', 'NEW')
        WHEN 'WAITING_ON_EMPLOYEE' THEN to_status IN ('IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'NEW')
        WHEN 'ON_HOLD'             THEN to_status IN ('IN_PROGRESS', 'RESOLVED', 'NEW')
        WHEN 'RESOLVED'            THEN to_status = 'CLOSED'
                                        OR to_status = CASE WHEN has_agent THEN 'IN_PROGRESS'
                                                            ELSE 'NEW' END
        WHEN 'CLOSED'              THEN to_status = CASE WHEN has_agent THEN 'IN_PROGRESS'
                                                         ELSE 'NEW' END
        ELSE false
    END
$$;

CREATE FUNCTION support_ticket_moves_by_the_graph() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'NEW' THEN
            RAISE EXCEPTION 'A request is raised as New, not %.', NEW.status
                USING ERRCODE = 'check_violation',
                      HINT = 'Raise it, then move it on. Every request starts in the incoming queue.';
        END IF;

        RETURN NEW;
    END IF;

    IF NEW.status = OLD.status THEN
        RETURN NEW;
    END IF;

    IF NOT support_move_allowed(OLD.status, NEW.status, OLD.assigned_agent_id IS NOT NULL) THEN
        RAISE EXCEPTION 'A request cannot move from % to %.', OLD.status, NEW.status
            USING ERRCODE = 'check_violation',
                  HINT = 'The moves allowed are the table in Support SRS section 5.';
    END IF;

    /* SUP 23, SUP 66. Handed back from an agent is New, marked Returned. */
    IF NEW.status = 'NEW' AND OLD.status NOT IN ('RESOLVED', 'CLOSED') AND NOT NEW.returned THEN
        RAISE EXCEPTION 'A request handed back from % goes to New marked Returned.', OLD.status
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END
$$;

CREATE TRIGGER support_ticket_moves_by_the_graph
    BEFORE INSERT OR UPDATE OF status ON support_ticket
    FOR EACH ROW
    EXECUTE FUNCTION support_ticket_moves_by_the_graph();

-- ------------------------------------------------------------------ who may be assigned it

/* SUP 11, SUP 12. Only to somebody holding the agent role, whose latest availability does not
   say away; nobody with no availability row has ever been marked away. Asked only when the
   agent changes, so a request reopened to the agent who had it stays theirs. */
CREATE FUNCTION support_ticket_assignable() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.assigned_agent_id IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.assigned_agent_id IS NOT DISTINCT FROM OLD.assigned_agent_id)
    THEN
        RETURN NEW;
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM support_role
         WHERE employee_id = NEW.assigned_agent_id
           AND role = 'AGENT'
           AND ended_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Employee % does not hold the agent role, so cannot be assigned a request.',
                        NEW.assigned_agent_id
            USING ERRCODE = 'check_violation';
    END IF;

    IF (SELECT available
          FROM support_availability
         WHERE agent_id = NEW.assigned_agent_id
         ORDER BY set_at DESC, id DESC
         LIMIT 1) IS FALSE
    THEN
        RAISE EXCEPTION 'Employee % is marked away, so cannot be assigned a request.',
                        NEW.assigned_agent_id
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END
$$;

CREATE TRIGGER support_ticket_assignable
    BEFORE INSERT OR UPDATE OF assigned_agent_id ON support_ticket
    FOR EACH ROW
    EXECUTE FUNCTION support_ticket_assignable();

-- ----------------------------------------------------------------- the version, SUP 22

/* Every change bumps it, whoever makes it and whatever it touches, so that a change made from a
   stale copy is refused by the WHERE version = expected that StatusService and RoutingService
   write (TDD 5). */
CREATE FUNCTION support_ticket_versioned() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();

    RETURN NEW;
END
$$;

CREATE TRIGGER support_ticket_versioned
    BEFORE UPDATE ON support_ticket
    FOR EACH ROW
    EXECUTE FUNCTION support_ticket_versioned();

-- --------------------------------------------------------------------- never deleted, SUP 70

CREATE TRIGGER support_ticket_is_never_deleted
    BEFORE DELETE ON support_ticket
    FOR EACH ROW
    EXECUTE FUNCTION refuse_delete(
        'A request is never deleted. One raised by mistake is closed with a note.'
    );

-- ---------------------------------------------------------------------- status history

/* Every move, with who made it, in which role, when, and any note (SUP 21). Written by
   StatusService in the same transaction as the move. NULL changed_by is the system closing a
   request when its window ends (SUP 32). */
CREATE TABLE support_status_change (
    id           BIGSERIAL PRIMARY KEY,
    ticket_id    BIGINT NOT NULL REFERENCES support_ticket(id),
    /* NULL on the row that raises it. */
    from_status  VARCHAR(20),
    to_status    VARCHAR(20) NOT NULL,
    note         TEXT,
    changed_by   BIGINT REFERENCES employee(id),
    changed_as   VARCHAR(8) NOT NULL CHECK (changed_as IN ('EMPLOYEE', 'AGENT', 'ADMIN', 'SYSTEM')),
    changed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    /* SUP 17. The seven, and nothing else. */
    CONSTRAINT sc_statuses_known CHECK (
        to_status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_EMPLOYEE',
                      'ON_HOLD', 'RESOLVED', 'CLOSED')
        AND (from_status IS NULL
             OR from_status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_EMPLOYEE',
                                'ON_HOLD', 'RESOLVED', 'CLOSED')))
);

/* A request's history, oldest first, which its page and the reports read. */
CREATE INDEX idx_support_status_change_ticket ON support_status_change (ticket_id, changed_at);

/* SUP 21, SUP 71. A past move is what happened, and the reports are built from it (TDD 3). */
CREATE TRIGGER support_status_change_is_never_changed
    BEFORE UPDATE ON support_status_change
    FOR EACH ROW
    EXECUTE FUNCTION refuse_update(
        'A past status change is what happened. Move the request instead, which adds a row.'
    );

CREATE TRIGGER support_status_change_is_never_deleted
    BEFORE DELETE ON support_status_change
    FOR EACH ROW
    EXECUTE FUNCTION refuse_delete('A past status change is kept for good.');

-- --------------------------------------------------------------------- routing history

/* Routed, reassigned, returned, and asked for escalation (SUP 11 to SUP 15, SUP 23 to SUP 25).
   Every kind but routing gives a reason. */
CREATE TABLE support_routing_event (
    id                  BIGSERIAL PRIMARY KEY,
    ticket_id           BIGINT NOT NULL REFERENCES support_ticket(id),
    kind                VARCHAR(10) NOT NULL
        CHECK (kind IN ('ROUTED', 'REASSIGNED', 'RETURNED', 'ESCALATION')),
    from_agent_id       BIGINT REFERENCES employee(id),
    to_agent_id         BIGINT REFERENCES employee(id),
    suggested_agent_id  BIGINT REFERENCES employee(id),
    priority_set        VARCHAR(10) REFERENCES support_priority(code),
    reason              TEXT,
    /* An escalation request: when the admin acted on it. The one column written later. */
    handled_at          TIMESTAMPTZ,
    by_id               BIGINT NOT NULL REFERENCES employee(id),
    at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT re_reason CHECK (kind = 'ROUTED' OR reason IS NOT NULL)
);

CREATE INDEX idx_support_routing_event_ticket ON support_routing_event (ticket_id, at);
/* The escalation requests still waiting on the admin, which the incoming queue marks. */
CREATE INDEX idx_support_routing_event_unhandled ON support_routing_event (ticket_id)
    WHERE kind = 'ESCALATION' AND handled_at IS NULL;

GRANT UPDATE (handled_at) ON support_routing_event TO lms_app;

/* TDD 4.3, 4.6. Append only, except that an escalation request is marked handled, once. */
CREATE FUNCTION support_routing_event_only_handled() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    unhandled support_routing_event;
BEGIN
    unhandled := NEW;
    unhandled.handled_at := NULL;

    IF OLD.handled_at IS NOT NULL OR NEW.handled_at IS NULL OR unhandled IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'A routing event is never changed, except to mark it handled once.'
            USING ERRCODE = 'restrict_violation',
                  HINT = 'Record what happened next as a new routing event.';
    END IF;

    RETURN NEW;
END
$$;

CREATE TRIGGER support_routing_event_only_handled
    BEFORE UPDATE ON support_routing_event
    FOR EACH ROW
    EXECUTE FUNCTION support_routing_event_only_handled();

CREATE TRIGGER support_routing_event_is_never_deleted
    BEFORE DELETE ON support_routing_event
    FOR EACH ROW
    EXECUTE FUNCTION refuse_delete('A routing event is kept for good.');

-- Down Migration

DROP TABLE IF EXISTS support_routing_event;
DROP FUNCTION IF EXISTS support_routing_event_only_handled();
DROP TABLE IF EXISTS support_status_change;
DROP TABLE IF EXISTS support_ticket;
DROP FUNCTION IF EXISTS support_ticket_versioned();
DROP FUNCTION IF EXISTS support_ticket_assignable();
DROP FUNCTION IF EXISTS support_ticket_moves_by_the_graph();
DROP FUNCTION IF EXISTS support_move_allowed(TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS support_ticket_numbered();
DROP TABLE IF EXISTS support_ticket_counter;
