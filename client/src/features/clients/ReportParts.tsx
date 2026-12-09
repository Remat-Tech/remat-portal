import { useState } from 'react';
import type { ReportFormat, ReportSection } from '../../api';
import { Icon } from '../../Icon';
import { Notice } from '../../problem';
import { Dialog, DialogFoot, Field, MenuButton, useSending } from './ui';

/**
 * What the meeting report (#291) and CEO report (#292) pages share: the written sections, the
 * dialog that writes them, the button that downloads it, and a dialog that asks before doing
 * something that cannot be undone.
 */

/** The most a section may hold, as the server has it. */
const MAX_SECTION_LENGTH = 10_000;

/** Downloading a report, as whichever of the two is picked (the user, 8 December 2026). */
export function DownloadMenu({
  busy,
  disabled,
  onPick,
}: {
  /** While the file is being made. */
  busy: boolean;
  disabled: boolean;
  onPick: (format: ReportFormat) => void;
}) {
  return (
    <MenuButton
      label={busy ? 'Preparing the download' : 'Download'}
      className="clients-download"
      disabled={disabled}
      items={[
        { what: 'docx', label: 'Word document' },
        { what: 'pdf', label: 'PDF' },
      ]}
      onPick={onPick}
    >
      <Icon name="download" />
      {busy ? 'Preparing…' : 'Download'}
    </MenuButton>
  );
}

/** The sections in runs: those under one shared heading together, and the rest. */
function inGroups(
  sections: readonly ReportSection[],
): { group: string | undefined; sections: ReportSection[] }[] {
  const groups: { group: string | undefined; sections: ReportSection[] }[] = [];

  for (const section of sections) {
    const last = groups.at(-1);
    if (last !== undefined && last.group === section.group) {
      last.sections.push(section);
    } else {
      groups.push({ group: section.group, sections: [section] });
    }
  }

  return groups;
}

/**
 * What the report says in words, which is what its download holds. A client's paragraph starts from
 * what was logged, for its author to reword (the user, 8 December 2026). None is needed to send it.
 */
export function WrittenSections({
  title = 'Written sections',
  sections,
  onWrite,
}: {
  title?: string;
  sections: readonly ReportSection[];
  /** Opens the dialog; only where the reader may write them. */
  onWrite?: () => void;
}) {
  return (
    <section className="clients-panel clients-report-section clients-report-written">
      <header className="clients-panel-head">
        <h3>{title}</h3>
        {onWrite === undefined ? null : (
          <button type="button" onClick={onWrite}>
            Write sections
          </button>
        )}
      </header>
      {inGroups(sections).map((run) => (
        <div key={run.sections[0]?.key} className="clients-report-written-group">
          {run.group === undefined ? null : <h4>{run.group}</h4>}
          <dl className="clients-report-written-list">
            {run.sections.map((section) => (
              <div key={section.key}>
                <dt>{section.heading}</dt>
                <dd className={section.body === null ? 'muted' : undefined}>
                  {section.body ?? 'Nothing written'}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

/** Writing every section in one go: a text box each, each may be left empty. */
export function SectionsDialog({
  sections,
  save,
  onClose,
  onSignedOut,
}: {
  sections: readonly ReportSection[];
  /** Sends the sections changed, by key; closes the dialog when it is done. */
  save: (words: Record<string, string>) => Promise<unknown>;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const [words, setWords] = useState<Record<string, string>>(() =>
    Object.fromEntries(sections.map((section) => [section.key, section.body ?? ''])),
  );
  const sending = useSending(() => undefined, onSignedOut);
  const fields = sections.map((section) => `sections.${section.key}`);
  const other = sending.other(fields);

  const changed = () =>
    Object.fromEntries(
      sections
        .filter((section) => words[section.key] !== (section.body ?? ''))
        .map((section) => [section.key, words[section.key] ?? '']),
    );

  return (
    <Dialog title="Write sections" intro="Each may be left empty." wide onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sending.send(() => save(changed()));
        }}
      >
        {inGroups(sections).map((run) => (
          <div key={run.sections[0]?.key} className="clients-report-fields">
            {run.group === undefined ? null : <h4>{run.group}</h4>}
            {run.sections.map((section) => (
              <Field
                key={section.key}
                label={section.heading}
                hint={
                  section.list === true
                    ? 'Write one on each line. Each becomes a bullet point.'
                    : undefined
                }
                error={sending.errorFor(`sections.${section.key}`)}
              >
                {({ id: fieldId, describedBy }) => (
                  <textarea
                    id={fieldId}
                    rows={4}
                    maxLength={MAX_SECTION_LENGTH}
                    value={words[section.key] ?? ''}
                    aria-describedby={describedBy}
                    disabled={sending.busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      setWords((was) => ({ ...was, [section.key]: value }));
                    }}
                  />
                )}
              </Field>
            ))}
          </div>
        ))}

        {other === undefined ? null : <Notice problem={other} />}

        <DialogFoot busy={sending.busy} doing="Saving…" done="Save" onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Asks before doing something that cannot be undone: sharing, submitting, discarding. */
export function ConfirmDialog({
  title,
  intro,
  doing,
  done,
  run,
  onClose,
  onSignedOut,
}: {
  title: string;
  intro: string;
  /** "Sharing…". */
  doing: string;
  /** "Share". */
  done: string;
  /** Does it; whatever follows, like closing the dialog, is the caller's. */
  run: () => Promise<unknown>;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const sending = useSending(() => undefined, onSignedOut);
  const other = sending.other([]);

  return (
    <Dialog title={title} intro={intro} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sending.send(run);
        }}
      >
        {other === undefined ? null : <Notice problem={other} />}
        <DialogFoot busy={sending.busy} doing={doing} done={done} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Accra is UTC all year, so the browser's UTC day is the company's. */
export function todayInAccra(): string {
  return new Date().toISOString().slice(0, 10);
}
