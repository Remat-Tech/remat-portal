import type { Client } from 'pg';

/**
 * Puts a deal into a POC of its own, straight in the database, as moving it to POC does (#285): a
 * POC made for its client and line and run by its owner, and the deal moved into it. For a test
 * that needs a deal in its POC without going the whole way there through the API. No stage history
 * is written.
 *
 * Inside the caller's transaction, since a POC's health is asked for at the commit. See
 * {@link intoItsPoc} for a caller with none.
 */
export async function intoItsPocWithin(
  db: Client,
  dealId: string,
  startedOn = 'CURRENT_DATE',
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO clients_poc
            (client_id, line_id, client_type_id, cs_lead_id, started_on, decision_on, created_by)
     SELECT o.client_id, p.line_id, c.type_id, o.owner_id, ${startedOn}, ${startedOn} + 70,
            o.owner_id
       FROM clients_opportunity o
       JOIN clients_product p ON p.id = o.product_id
       JOIN clients_client c ON c.id = o.client_id
      WHERE o.id = $1
     RETURNING id`,
    [dealId],
  );

  /* #286. Every POC starts On Track, which the database holds at the commit. */
  await db.query(
    `INSERT INTO clients_poc_health (poc_id, health, set_by)
     SELECT $1, 'ON_TRACK', created_by FROM clients_poc WHERE id = $1`,
    [rows[0].id],
  );

  await db.query(
    `UPDATE clients_opportunity SET has_poc = true, stage = 'POC', poc_id = $2 WHERE id = $1`,
    [dealId, rows[0].id],
  );

  return rows[0].id;
}

/** {@link intoItsPocWithin}, in a transaction of its own, committed. */
export async function intoItsPoc(db: Client, dealId: string): Promise<string> {
  await db.query('BEGIN');
  try {
    const pocId = await intoItsPocWithin(db, dealId);
    await db.query('COMMIT');

    return pocId;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}
