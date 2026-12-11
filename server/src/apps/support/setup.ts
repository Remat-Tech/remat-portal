/**
 * The lists the request form is built from, and whether it asks for a priority: kept by a support
 * admin. #318, Support SRS SUP 50, SUP 51, SUP 52, TDD 4.1.
 *
 * A request type is named once, ignoring case and surrounding spaces, and listed in the order the
 * admin puts it in. A retired type stays on the requests that used it and is not offered on new
 * ones; it can be restored. The four priorities are fixed: the admin rewords what each means.
 */

/** What a request is about. */
export interface RequestType {
  id: string;
  name: string;
  /** Its place on the form, lowest first. */
  sort: number;
  /** When it stopped being offered, or null while it is. */
  retiredAt: Date | null;
}

/** Low, Medium, High or Critical, and what each means. */
export interface Priority {
  code: string;
  label: string;
  meaning: string;
  /** 1 is the most urgent. */
  rank: number;
}

/** The Settings tab. */
export interface SupportSetup {
  /** Those offered, in the form's order, then the retired ones. */
  types: RequestType[];
  /** Most urgent first. */
  priorities: Priority[];
  /** Whether an employee may suggest a priority when they raise a request (SUP 05). */
  employeesMaySuggestPriority: boolean;
}

/** The longest type name the column holds. */
export const MAX_TYPE_NAME_LENGTH = 80;

/** The longest meaning a priority may have: two short sentences (the user, 10 December 2026). */
export const MAX_MEANING_LENGTH = 160;

/** A request body that makes no sense, naming the field to fix. */
export class InvalidSupportSetup extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'InvalidSupportSetup';
    this.field = field;
  }
}

/** A type's name, trimmed, from a request body. */
export function readTypeName(body: unknown): string {
  const name = fieldsOf(body).name;

  if (typeof name !== 'string' || name.trim() === '') {
    throw new InvalidSupportSetup('name', 'Give the request type a name.');
  }
  if (name.trim().length > MAX_TYPE_NAME_LENGTH) {
    throw new InvalidSupportSetup(
      'name',
      `Keep the name to ${String(MAX_TYPE_NAME_LENGTH)} characters.`,
    );
  }

  return name.trim();
}

/** A priority's meaning, trimmed, from a request body. */
export function readMeaning(body: unknown): string {
  const meaning = fieldsOf(body).meaning;

  if (typeof meaning !== 'string' || meaning.trim() === '') {
    throw new InvalidSupportSetup(
      'meaning',
      'Say what this priority means, so that people can choose it.',
    );
  }
  if (meaning.trim().length > MAX_MEANING_LENGTH) {
    throw new InvalidSupportSetup(
      'meaning',
      `Keep the meaning to ${String(MAX_MEANING_LENGTH)} characters, so it fits beside the choice ` +
        'on the form.',
    );
  }

  return meaning.trim();
}

/** Which way a type moves in the list. */
export type Direction = 'up' | 'down';

export function readDirection(body: unknown): Direction {
  const direction = fieldsOf(body).direction;

  if (direction !== 'up' && direction !== 'down') {
    throw new InvalidSupportSetup('direction', 'Move the type up or down.');
  }

  return direction;
}

/** The settings the tab changes, from a request body. */
export function readMaySuggest(body: unknown): boolean {
  const allowed = fieldsOf(body).employeesMaySuggestPriority;

  if (typeof allowed !== 'boolean') {
    throw new InvalidSupportSetup(
      'employeesMaySuggestPriority',
      'Say whether employees may suggest a priority.',
    );
  }

  return allowed;
}

/** Whether a string could be a BIGSERIAL id, so a nonsense one is not found rather than a 500. */
export function isAnId(value: string): boolean {
  return /^\d{1,18}$/.test(value);
}

/** The name is another type's already, ignoring case and spaces. */
export class SupportTypeNameTaken extends Error {
  constructor(name: string) {
    super(
      `There is already a request type called ${name}. Each type is named once, so that ` +
        'people know which to choose. A retired one can be restored instead.',
    );
    this.name = 'SupportTypeNameTaken';
  }
}

/** Retiring it would leave the form with nothing to choose (SUP 04). */
export class SupportLastTypeOnTheForm extends Error {
  constructor() {
    super('Keep at least one request type on the form. Add or restore another first.');
    this.name = 'SupportLastTypeOnTheForm';
  }
}

export class SupportTypeNotFound extends Error {
  constructor() {
    super('No request type matches that. Refresh the page to see the types as they are now.');
    this.name = 'SupportTypeNotFound';
  }
}

export class SupportPriorityNotFound extends Error {
  constructor() {
    super('No priority matches that. Refresh the page to see them as they are now.');
    this.name = 'SupportPriorityNotFound';
  }
}

function fieldsOf(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}
