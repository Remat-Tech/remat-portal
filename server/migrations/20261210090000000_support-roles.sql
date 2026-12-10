-- Up Migration

-- Who works in support, whether they are in, and the settings the support lead keeps. #316,
-- Support TDD 4.1, 4.5 and 14 (migration 1), SRS SUP 52, SUP 54, SUP 55, SUP 63.
--
-- Two granted roles, as Clients has: an agent works on requests assigned to them, an admin
-- routes them. Neither is derived from anything the company already keeps. Grants end, they are
-- not deleted, so the table is the history of who held what and who decided it.

CREATE TABLE support_role (
    id           BIGSERIAL PRIMARY KEY,
    employee_id  BIGINT NOT NULL REFERENCES employee(id),
    role         VARCHAR(6) NOT NULL CHECK (role IN ('ADMIN', 'AGENT')),
    granted_by   BIGINT NOT NULL REFERENCES employee(id),
    granted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at     TIMESTAMPTZ,
    /* NULL when it ended because the holder left and nobody acted (SRS SUP 66). */
    ended_by     BIGINT REFERENCES employee(id),
    ended_reason VARCHAR(8) CHECK (ended_reason IN ('REVOKED', 'LEFT'))
);

/* A person holds each role once at a time, and may be granted it again once it has ended.
   Named for support, because index names are schema wide and clients has a uq_clients_role_live. */
CREATE UNIQUE INDEX uq_support_role_live ON support_role (employee_id, role) WHERE ended_at IS NULL;

/* A grant is ended, and nothing else about it ever changes; nothing is deleted. */
GRANT UPDATE (ended_at, ended_by, ended_reason) ON support_role TO lms_app;

-- ------------------------------------------------------------------------- availability

/* Whether an agent is in or away, as a history: every change is a new row, and the latest one
   per agent is where they stand (SUP 55). An agent with no row at all is available. Assignment
   reads it, in the trigger on support_ticket (#316). */
CREATE TABLE support_availability (
    id         BIGSERIAL PRIMARY KEY,
    agent_id   BIGINT NOT NULL REFERENCES employee(id),
    available  BOOLEAN NOT NULL,
    set_by     BIGINT NOT NULL REFERENCES employee(id),
    set_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* The latest row per agent, which every assignment and the agent list ask for. */
CREATE INDEX idx_support_availability_latest ON support_availability (agent_id, set_at DESC, id DESC);

/* Default privileges give lms_app SELECT and INSERT: written once and read. */

-- ----------------------------------------------------------------------------- settings

/* One row, ever: the CHECK on id. */
CREATE TABLE support_settings (
    id                            SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    reopen_window_hours           INTEGER NOT NULL DEFAULT 24 CHECK (reopen_window_hours > 0),
    unrouted_reminder_minutes     INTEGER NOT NULL DEFAULT 120 CHECK (unrouted_reminder_minutes > 0),
    employee_may_suggest_priority BOOLEAN NOT NULL DEFAULT true,
    backup_admin_id               BIGINT REFERENCES employee(id),
    updated_by                    BIGINT REFERENCES employee(id),
    updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER support_settings_set_updated_at
    BEFORE UPDATE ON support_settings
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

/* The row the application reads and changes. The fixtures put it back after reloading, because
   it points at an employee and their TRUNCATE ... CASCADE empties it. */
INSERT INTO support_settings DEFAULT VALUES;

/* Changed, never added to: the one row is already here. */
REVOKE INSERT ON support_settings FROM lms_app;
GRANT UPDATE (reopen_window_hours, unrouted_reminder_minutes, employee_may_suggest_priority,
              backup_admin_id, updated_by)
    ON support_settings TO lms_app;

-- Down Migration

DROP TABLE IF EXISTS support_settings;
DROP TABLE IF EXISTS support_availability;
DROP TABLE IF EXISTS support_role;
