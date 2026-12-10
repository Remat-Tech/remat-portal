-- Up Migration

-- A request's conversation, its files, and how far each person has read it. #316, Support
-- TDD 4.4, 4.6 and 14 (migration 4), SRS SUP 37 to SUP 42, SUP 70, SUP 71.

-- ----------------------------------------------------------------------------- messages

/* One thread per request: replies and internal notes together, in time order (SUP 37,
   SUP 38). Which of them a requester is shown is decided in the query, by supportPolicy
   (SUP 39, SUP 68). */
CREATE TABLE support_message (
    id           BIGSERIAL PRIMARY KEY,
    ticket_id    BIGINT NOT NULL REFERENCES support_ticket(id),
    author_id    BIGINT NOT NULL REFERENCES employee(id),
    author_as    VARCHAR(8) NOT NULL CHECK (author_as IN ('EMPLOYEE', 'AGENT', 'ADMIN')),
    visibility   VARCHAR(8) NOT NULL DEFAULT 'PUBLIC' CHECK (visibility IN ('PUBLIC', 'INTERNAL')),
    /* NULL where the message is only files (SUP 40). */
    body         TEXT,
    /* The saved reply it was started from. Its table comes with migration 5 (TDD 14), and the
       reference with it. */
    template_id  BIGINT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    /* A requester never writes an internal note. */
    CONSTRAINT m_employee_public CHECK (author_as <> 'EMPLOYEE' OR visibility = 'PUBLIC')
);

/* A request's conversation, in order. */
CREATE INDEX idx_support_message_ticket ON support_message (ticket_id, id);

/* SUP 71. */
CREATE TRIGGER support_message_is_never_changed
    BEFORE UPDATE ON support_message
    FOR EACH ROW
    EXECUTE FUNCTION refuse_update('A message is never edited once it is sent. Write another.');

/* SUP 70. */
CREATE TRIGGER support_message_is_never_deleted
    BEFORE DELETE ON support_message
    FOR EACH ROW
    EXECUTE FUNCTION refuse_delete('A message is kept for good.');

-- -------------------------------------------------------------------------- attachments

/* On the request itself, or on one message, never both (SUP 41, TDD 10). The file is in the
   portal's private bucket under support/; this is what is known about it. */
CREATE TABLE support_attachment (
    id                 BIGSERIAL PRIMARY KEY,
    ticket_id          BIGINT REFERENCES support_ticket(id),
    message_id         BIGINT REFERENCES support_message(id),
    original_filename  VARCHAR(255) NOT NULL,
    /* support/{ticket number}/{uuid}. */
    storage_key        VARCHAR(512) NOT NULL UNIQUE,
    /* Sniffed from the content, not taken from the name or the browser. */
    content_type       VARCHAR(100) NOT NULL,
    size_bytes         BIGINT NOT NULL CHECK (size_bytes <= 10485760),
    checksum_sha256    CHAR(64) NOT NULL,
    uploaded_by        BIGINT NOT NULL REFERENCES employee(id),
    uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT att_owner CHECK (num_nonnulls(ticket_id, message_id) = 1)
);

CREATE INDEX idx_support_attachment_ticket ON support_attachment (ticket_id)
    WHERE ticket_id IS NOT NULL;
CREATE INDEX idx_support_attachment_message ON support_attachment (message_id)
    WHERE message_id IS NOT NULL;

CREATE TRIGGER support_attachment_is_never_changed
    BEFORE UPDATE ON support_attachment
    FOR EACH ROW
    EXECUTE FUNCTION refuse_update('An attachment is never changed. Add another file instead.');

CREATE TRIGGER support_attachment_is_never_deleted
    BEFORE DELETE ON support_attachment
    FOR EACH ROW
    EXECUTE FUNCTION refuse_delete('An attachment is kept for good.');

-- ------------------------------------------------------------------------ read positions

/* How far each person has read each conversation: the last message they have seen (SUP 42).
   Moved on as they read; a request with a message past it is marked unread. */
CREATE TABLE support_read (
    ticket_id        BIGINT NOT NULL REFERENCES support_ticket(id),
    reader_id        BIGINT NOT NULL REFERENCES employee(id),
    last_message_id  BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (ticket_id, reader_id)
);

GRANT UPDATE (last_message_id) ON support_read TO lms_app;

-- Down Migration

DROP TABLE IF EXISTS support_read;
DROP TABLE IF EXISTS support_attachment;
DROP TABLE IF EXISTS support_message;
