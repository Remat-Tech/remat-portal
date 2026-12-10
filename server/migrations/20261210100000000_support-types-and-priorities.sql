-- Up Migration

-- What a request is about, and how urgent it is. #316, Support TDD 4.1 and 14 (migration 2),
-- SRS SUP 04, SUP 05, SUP 50, SUP 51.
--
-- Both are lists the admin keeps. Retired, never deleted, so a request keeps the type and
-- priority it was raised with.

CREATE TABLE support_request_type (
    id           BIGSERIAL PRIMARY KEY,
    name         VARCHAR(80) NOT NULL,
    description  TEXT,
    sort         SMALLINT NOT NULL DEFAULT 0,
    retired_at   TIMESTAMPTZ
);

/* Each named once, ignoring case and surrounding spaces. Named for support, because index names
   are schema wide. */
CREATE UNIQUE INDEX uq_support_request_type_name ON support_request_type (lower(btrim(name)));

GRANT UPDATE (name, description, sort, retired_at) ON support_request_type TO lms_app;

/* The types the Business Overview names, and a catch-all, so that a request can be raised
   before the setup screen exists (TDD 16, stage 4). The admin renames and retires them. */
INSERT INTO support_request_type (name, sort) VALUES
    ('Hardware', 1),
    ('Software', 2),
    ('Network', 3),
    ('Access', 4),
    ('Other', 5);

-- --------------------------------------------------------------------------- priorities

CREATE TABLE support_priority (
    code        VARCHAR(10) PRIMARY KEY,
    label       VARCHAR(40) NOT NULL,
    /* Shown on the form, beside each choice (SUP 05). */
    meaning     TEXT NOT NULL,
    /* 1 is the most urgent. The queues sort by it. */
    rank        SMALLINT NOT NULL UNIQUE,
    retired_at  TIMESTAMPTZ
);

/* The admin keeps the wording (SUP 51). The codes and their order are fixed. */
GRANT UPDATE (label, meaning, retired_at) ON support_priority TO lms_app;

INSERT INTO support_priority (code, label, meaning, rank) VALUES
    ('CRITICAL', 'Critical',
     'Work has stopped for many people, or for a client, and there is no way round it.', 1),
    ('HIGH', 'High',
     'You cannot do an important part of your work, and there is no way round it.', 2),
    ('MEDIUM', 'Medium',
     'Something is not working, but you can carry on, more slowly or another way.', 3),
    ('LOW', 'Low',
     'A question, a small fault, or something that would be nice to have.', 4);

-- Down Migration

DROP TABLE IF EXISTS support_priority;
DROP TABLE IF EXISTS support_request_type;
