-- Up Migration

-- Portal emails from an address of their own.
--
-- Leave emails go from MAIL_FROM_ADDRESS (leave@), as Rota. The portal's own emails (the
-- directory's and Clients', which are the ones queued here) go from
-- MAIL_PORTAL_FROM_ADDRESS (noreply@), as the Remat Portal. The address is read when the message
-- is sent rather than copied onto the row, so a change of address applies to what is still
-- queued; the row keeps only which of the two it goes from.
--
-- Every row already queued is a directory or Clients email, so every one is the portal's.

ALTER TABLE email_outbox ADD COLUMN from_portal BOOLEAN NOT NULL DEFAULT false;

UPDATE email_outbox SET from_portal = true;

COMMENT ON COLUMN email_outbox.from_portal IS
    'Sent from MAIL_PORTAL_FROM_ADDRESS rather than MAIL_FROM_ADDRESS.';


-- Down Migration

ALTER TABLE email_outbox DROP COLUMN from_portal;
