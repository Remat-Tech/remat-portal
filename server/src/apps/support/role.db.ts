/** Database access for support grants. #317, Support TDD 4.5. */

import type { Kysely, Selectable } from 'kysely';
import type { Database } from '../../core/db/index.js';
import type { SupportRoleTable } from '../../core/db/schema.js';
import { type EndedReason, type Grant, type SupportRole, SupportRoleAlreadyHeld } from './role.js';

/** The unique index that holds a person to one live grant of each role. */
const ONE_LIVE_GRANT = 'uq_support_role_live';

export class SupportRoleRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /** Every live grant, oldest first. */
  async live(): Promise<Grant[]> {
    const rows = await this.db
      .selectFrom('support_role')
      .selectAll()
      .where('ended_at', 'is', null)
      .orderBy('granted_at')
      .orderBy('id')
      .execute();

    return rows.map(grantFrom);
  }

  /** The roles one person holds today. Empty for most staff. */
  async rolesOf(employeeId: string): Promise<SupportRole[]> {
    const rows = await this.db
      .selectFrom('support_role')
      .select('role')
      .where('employee_id', '=', employeeId)
      .where('ended_at', 'is', null)
      .execute();

    return rows.map((row) => row.role as SupportRole);
  }

  async findById(id: string): Promise<Grant | undefined> {
    const row = await this.db
      .selectFrom('support_role')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();

    return row === undefined ? undefined : grantFrom(row);
  }

  /**
   * Grants a role. A second live grant of the same role is refused by the database, which is
   * the answer even when two administrators press the button at once.
   */
  async grant(
    employeeId: string,
    role: SupportRole,
    grantedBy: string,
    nameForTheRefusal: string,
  ): Promise<Grant> {
    try {
      const row = await this.db
        .insertInto('support_role')
        .values({ employee_id: employeeId, role, granted_by: grantedBy })
        .returningAll()
        .executeTakeFirstOrThrow();

      return grantFrom(row);
    } catch (error) {
      if ((error as { constraint?: unknown }).constraint === ONE_LIVE_GRANT) {
        throw new SupportRoleAlreadyHeld(nameForTheRefusal, role);
      }
      throw error;
    }
  }

  /**
   * Ends a live grant. Undefined where it had already ended, so a second press, or two
   * administrators at once, cannot rewrite who ended it and when.
   */
  async end(id: string, endedBy: string | null, reason: EndedReason): Promise<Grant | undefined> {
    const row = await this.db
      .updateTable('support_role')
      .set({ ended_at: new Date(), ended_by: endedBy, ended_reason: reason })
      .where('id', '=', id)
      .where('ended_at', 'is', null)
      .returningAll()
      .executeTakeFirst();

    return row === undefined ? undefined : grantFrom(row);
  }
}

function grantFrom(row: Selectable<SupportRoleTable>): Grant {
  return {
    id: row.id,
    employeeId: row.employee_id,
    /* The table's CHECKs are what make these two casts safe. */
    role: row.role as SupportRole,
    grantedBy: row.granted_by,
    grantedAt: row.granted_at,
    endedAt: row.ended_at,
    endedBy: row.ended_by,
    endedReason: row.ended_reason as EndedReason | null,
  };
}
