-- Up Migration

-- Request types, priorities and whether employees may suggest one, kept by a support admin, and
-- every change to them in the audit log. #318, Support TDD 4.1 and 13, SRS SUP 50, SUP 51,
-- SUP 52, SUP 72.
--
-- TDD 14 puts the audit triggers in migration 6, with the rest of the setup tables. #318 asks
-- for these three now, because it is what changes them; #344 adds the others.

/* A type with no name cannot be chosen from a list. */
ALTER TABLE support_request_type
    ADD CONSTRAINT rt_name_given CHECK (btrim(name) <> '');

/* Shown in a small card beside each choice on the form (SUP 05): two short sentences at most
   (the user, 10 December 2026). */
ALTER TABLE support_priority
    ADD CONSTRAINT p_meaning_shape CHECK (btrim(meaning) <> '' AND char_length(meaning) <= 160);

CREATE TRIGGER support_request_type_is_audited
    AFTER INSERT OR UPDATE OR DELETE ON support_request_type
    FOR EACH ROW EXECUTE FUNCTION record_in_audit_log();

/* Filed under the code: the priorities have no id. */
CREATE TRIGGER support_priority_is_audited
    AFTER INSERT OR UPDATE OR DELETE ON support_priority
    FOR EACH ROW EXECUTE FUNCTION record_in_audit_log('code');

/* updated_by is who saved, which the entry already says, so it is noise as updated_at is: an
   admin saving what was already there writes nothing. */
CREATE TRIGGER support_settings_is_audited
    AFTER INSERT OR UPDATE OR DELETE ON support_settings
    FOR EACH ROW EXECUTE FUNCTION record_in_audit_log('id', 'updated_by');

-- Down Migration

DROP TRIGGER IF EXISTS support_settings_is_audited ON support_settings;
DROP TRIGGER IF EXISTS support_priority_is_audited ON support_priority;
DROP TRIGGER IF EXISTS support_request_type_is_audited ON support_request_type;

ALTER TABLE support_priority DROP CONSTRAINT IF EXISTS p_meaning_shape;
ALTER TABLE support_request_type DROP CONSTRAINT IF EXISTS rt_name_given;
