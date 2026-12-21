/**
 * Database access for request types, priorities and the settings the Settings tab changes. #318,
 * Support TDD 4.1.
 *
 * Every write goes through `recording()`, so the audit trigger on each table knows who made it
 * (SUP 72). Nothing here deletes; lms_app holds no DELETE on any of them.
 */

import type { Kysely, Selectable } from 'kysely';
import type { Attribution } from '../../core/audit/audit.js';
import type { Database } from '../../core/db/index.js';
import { recording } from '../../core/db/recording.js';
import type { SupportPriorityTable, SupportRequestTypeTable } from '../../core/db/schema.js';
import {
  type Direction,
  type Priority,
  type RequestType,
  SupportLastTypeOnTheForm,
  type SupportSetup,
  SupportTypeNameTaken,
} from './setup.js';

/** The unique index that holds each type's name to one row, ignoring case and spaces. */
const NAME_TAKEN = 'uq_support_request_type_name';

export class SupportSetupRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /** Everything the Settings tab shows. */
  async setup(): Promise<SupportSetup> {
    const [types, priorities, settings] = await Promise.all([
      this.db.selectFrom('support_request_type').selectAll().execute(),
      this.db
        .selectFrom('support_priority')
        .selectAll()
        .where('retired_at', 'is', null)
        .orderBy('rank')
        .execute(),
      this.db
        .selectFrom('support_settings')
        .select('employee_may_suggest_priority')
        .executeTakeFirstOrThrow(),
    ]);

    const all = types.map(typeFrom);
    const retired = all
      .filter((one) => one.retiredAt !== null)
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      types: [...inFormOrder(all.filter((one) => one.retiredAt === null)), ...retired],
      priorities: priorities.map(priorityFrom),
      employeesMaySuggestPriority: settings.employee_may_suggest_priority,
    };
  }

  /**
   * The types a new request may be given, in the form's order. Read on every load of the form,
   * so a type added a moment ago is offered and one retired a moment ago is not.
   */
  async offeredTypes(): Promise<RequestType[]> {
    const rows = await this.db
      .selectFrom('support_request_type')
      .selectAll()
      .where('retired_at', 'is', null)
      .execute();

    return inFormOrder(rows.map(typeFrom));
  }

  /**
   * The priorities an employee may suggest on the form, most urgent first, or null where the admin
   * has said they may not (SUP 05, SUP 52).
   */
  async suggestablePriorities(): Promise<Priority[] | null> {
    const settings = await this.db
      .selectFrom('support_settings')
      .select('employee_may_suggest_priority')
      .executeTakeFirstOrThrow();

    if (!settings.employee_may_suggest_priority) {
      return null;
    }

    return this.priorities();
  }

  /** Every priority in use, most urgent first, whoever is choosing one. */
  async priorities(): Promise<Priority[]> {
    const rows = await this.db
      .selectFrom('support_priority')
      .selectAll()
      .where('retired_at', 'is', null)
      .orderBy('rank')
      .execute();

    return rows.map(priorityFrom);
  }

  async findType(id: string): Promise<RequestType | undefined> {
    const row = await this.db
      .selectFrom('support_request_type')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();

    return row === undefined ? undefined : typeFrom(row);
  }

  /** Adds a type at the end of the form. */
  async addType(by: Attribution, name: string): Promise<RequestType> {
    return named(name, () =>
      recording(this.db, by, async (on) => {
        const row = await on
          .insertInto('support_request_type')
          .values({ name, sort: (await lastPlace(on)) + 1 })
          .returningAll()
          .executeTakeFirstOrThrow();

        return typeFrom(row);
      }),
    );
  }

  /** Renames a type. False where there is no such type. */
  async renameType(by: Attribution, id: string, name: string): Promise<boolean> {
    return named(name, () =>
      recording(this.db, by, async (on) => {
        const result = await on
          .updateTable('support_request_type')
          .set({ name })
          .where('id', '=', id)
          .executeTakeFirst();

        return result.numUpdatedRows > 0n;
      }),
    );
  }

  /**
   * Moves an offered type one place up or down the form. The offered types are locked and
   * numbered again from one, so two admins moving types at once take turns rather than leave two
   * with the same place. One already at the top or bottom, or retired, stays where it is.
   */
  async moveType(by: Attribution, id: string, direction: Direction): Promise<void> {
    await recording(this.db, by, async (on) => {
      const offered = inFormOrder((await lockOffered(on)).map(typeFrom));
      const from = offered.findIndex((one) => one.id === id);
      const to = direction === 'up' ? from - 1 : from + 1;

      if (from === -1 || to < 0 || to >= offered.length) {
        return;
      }

      [offered[from], offered[to]] = [offered[to], offered[from]];

      for (const [index, one] of offered.entries()) {
        if (one.sort !== index + 1) {
          await on
            .updateTable('support_request_type')
            .set({ sort: index + 1 })
            .where('id', '=', one.id)
            .execute();
        }
      }
    });
  }

  /**
   * Stops offering a type. Refused where it is the last one offered, judged with the offered types
   * locked, so two admins retiring the last two at once cannot leave the form with none.
   * Retiring one already retired keeps when it first was.
   */
  async retireType(by: Attribution, id: string): Promise<void> {
    await recording(this.db, by, async (on) => {
      const offered = await lockOffered(on);

      if (offered.length === 1 && offered[0].id === id) {
        throw new SupportLastTypeOnTheForm();
      }

      await on
        .updateTable('support_request_type')
        .set({ retired_at: new Date() })
        .where('id', '=', id)
        .where('retired_at', 'is', null)
        .execute();
    });
  }

  /** Offers a retired type again, at the end of the form. */
  async restoreType(by: Attribution, id: string): Promise<void> {
    await recording(this.db, by, async (on) => {
      await on
        .updateTable('support_request_type')
        .set({ retired_at: null, sort: (await lastPlace(on)) + 1 })
        .where('id', '=', id)
        .where('retired_at', 'is not', null)
        .execute();
    });
  }

  /** Rewords what a priority means. False where there is no such priority. */
  async rewordPriority(by: Attribution, code: string, meaning: string): Promise<boolean> {
    return recording(this.db, by, async (on) => {
      const result = await on
        .updateTable('support_priority')
        .set({ meaning })
        .where('code', '=', code)
        .where('retired_at', 'is', null)
        .executeTakeFirst();

      return result.numUpdatedRows > 0n;
    });
  }

  /** Whether employees may suggest a priority, and who said so. */
  async setMaySuggest(by: Attribution, allowed: boolean): Promise<void> {
    await recording(this.db, by, (on) =>
      on
        .updateTable('support_settings')
        .set({ employee_may_suggest_priority: allowed, updated_by: by.employeeId })
        .execute(),
    );
  }
}

/** The offered types, locked for the rest of the transaction. */
function lockOffered(on: Kysely<Database>): Promise<Selectable<SupportRequestTypeTable>[]> {
  return on
    .selectFrom('support_request_type')
    .selectAll()
    .where('retired_at', 'is', null)
    .forUpdate()
    .execute();
}

/** The highest place any offered type has, or 0 with none. */
async function lastPlace(on: Kysely<Database>): Promise<number> {
  const row = await on
    .selectFrom('support_request_type')
    .select((eb) => eb.fn.max('sort').as('last'))
    .where('retired_at', 'is', null)
    .executeTakeFirst();

  return Number(row?.last ?? 0);
}

/** By place, and by when they were added where two share one. */
function inFormOrder(types: RequestType[]): RequestType[] {
  return [...types].sort((a, b) => a.sort - b.sort || Number(a.id) - Number(b.id));
}

/** Runs a write that sets a name, turning a name already taken into the sentence for it. */
async function named<T>(name: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { constraint?: unknown }).constraint === NAME_TAKEN) {
      throw new SupportTypeNameTaken(name);
    }
    throw error;
  }
}

function typeFrom(row: Selectable<SupportRequestTypeTable>): RequestType {
  return { id: row.id, name: row.name, sort: row.sort, retiredAt: row.retired_at };
}

function priorityFrom(row: Selectable<SupportPriorityTable>): Priority {
  return { code: row.code, label: row.label, meaning: row.meaning, rank: row.rank };
}
