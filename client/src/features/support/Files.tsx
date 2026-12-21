import { type ReactNode, useId, useRef, useState } from 'react';
import {
  SUPPORT_FILE_ACCEPT,
  SUPPORT_FILE_BYTES,
  SUPPORT_FILES,
  type SupportFile,
  supportFileDownloadPath,
  supportFileOpenPath,
} from '../../api';
import { Icon } from '../../Icon';
import { InfoTip } from '../clients/ui';

/**
 * Files on requests: choosing them, on the New request form and in the reply box, and opening them
 * from the conversation. #324, Support SRS SUP 40, SUP 41, drawn from the user's mockups.
 *
 * What a file is, and whether it may be kept, is the server's to say from its bytes. What is
 * checked here is only what the browser can see: how many there are, and how big.
 */

/** The files chosen and not yet sent. */
export interface ChosenFiles {
  files: File[];
  /** What is wrong with them, said beside them. */
  error: string | undefined;
  add: (more: File[]) => void;
  remove: (file: File) => void;
  /** Puts a refusal of the server's beside them. */
  refuse: (error: string | undefined) => void;
  /** They are sent. */
  clear: () => void;
}

export function useFiles(): ChosenFiles {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);

  return {
    files,
    error,
    add: (more) => {
      const small = more.filter((file) => file.size <= SUPPORT_FILE_BYTES);
      const large = more.find((file) => file.size > SUPPORT_FILE_BYTES);

      setFiles([...files, ...small].slice(0, SUPPORT_FILES));
      /* The server's own words (attachment.ts), said before anything is sent. */
      setError(
        large !== undefined
          ? `“${large.name}” is over 10 MB, the most a file can be. Attach a smaller copy.`
          : files.length + small.length > SUPPORT_FILES
            ? `Attach up to ${String(SUPPORT_FILES)} files at once. The rest can go in another message.`
            : undefined,
      );
    },
    remove: (file) => {
      setFiles(files.filter((one) => one !== file));
      setError(undefined);
    },
    refuse: setError,
    clear: () => {
      setFiles([]);
      setError(undefined);
    },
  };
}

/** The New request form's: a dashed area to click or to drop files on, and a chip for each. */
export function FileArea({ chosen, disabled }: { chosen: ChosenFiles; disabled: boolean }) {
  const id = useId();
  const [over, setOver] = useState(false);

  return (
    <div className={`support-form-field${chosen.error === undefined ? '' : ' has-error'}`}>
      <div className="support-label-row">
        <span id={`${id}-label`} className="support-field-label">
          Attachments
        </span>
        <InfoTip
          about="attachments"
          text={`Optional. Up to ${String(SUPPORT_FILES)} files of 10 MB each: PDF, Word, Excel, PowerPoint, PNG or JPG, or text named .txt, .log or .csv.`}
        />
      </div>
      <Picker chosen={chosen} disabled={disabled}>
        {(choose) => (
          <button
            type="button"
            id={`${id}-area`}
            data-field="files"
            className={`support-file-area${over ? ' is-over' : ''}`}
            aria-labelledby={`${id}-label ${id}-area`}
            aria-describedby={chosen.error === undefined ? undefined : `${id}-error`}
            disabled={disabled}
            onClick={choose}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => {
              setOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              chosen.add([...event.dataTransfer.files]);
            }}
          >
            Click to choose files: screenshots, logs, documents
          </button>
        )}
      </Picker>
      <ChosenList chosen={chosen} disabled={disabled} />
      <FilesError chosen={chosen} id={`${id}-error`} />
    </div>
  );
}

/** The reply box's: a round button with a paper clip. Its chips and error are drawn apart. */
export function AttachButton({
  chosen,
  disabled,
  errorId,
}: {
  chosen: ChosenFiles;
  disabled: boolean;
  errorId: string;
}) {
  return (
    <Picker chosen={chosen} disabled={disabled}>
      {(choose) => (
        <button
          type="button"
          className="support-attach"
          aria-label="Attach files"
          title="Attach files"
          aria-describedby={chosen.error === undefined ? undefined : errorId}
          disabled={disabled}
          onClick={choose}
        >
          <Icon name="clip" />
        </button>
      )}
    </Picker>
  );
}

/** The browser's own file chooser, opened by whatever `children` draws. */
function Picker({
  chosen,
  disabled,
  children,
}: {
  chosen: ChosenFiles;
  disabled: boolean;
  children: (choose: () => void) => ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={SUPPORT_FILE_ACCEPT}
        disabled={disabled}
        onChange={(event) => {
          chosen.add([...(event.target.files ?? [])]);
          /* So that a file taken off can be chosen again. */
          event.target.value = '';
        }}
      />
      {children(() => {
        input.current?.click();
      })}
    </>
  );
}

/** A chip for each file chosen, with a cross that takes it off again. */
export function ChosenList({ chosen, disabled }: { chosen: ChosenFiles; disabled: boolean }) {
  return chosen.files.length === 0 ? null : (
    <ul className="support-files" aria-label="Files to send">
      {chosen.files.map((file, index) => (
        <li key={`${String(index)}-${file.name}`} className="support-file">
          <span className="support-file-name">{file.name}</span>
          <button
            type="button"
            className="support-file-remove"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => {
              chosen.remove(file);
            }}
          >
            <span aria-hidden="true">×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function FilesError({ chosen, id }: { chosen: ChosenFiles; id: string }) {
  return chosen.error === undefined ? null : (
    <p id={id} className="support-field-error support-files-error" role="alert">
      {chosen.error}
    </p>
  );
}

/**
 * The files on a message. A PDF or a picture opens in a new tab, and anything else is saved (the
 * user, 21 December 2026). The server asks who is asking each time, whichever it is.
 */
export function SentFiles({ files }: { files: SupportFile[] }) {
  return files.length === 0 ? null : (
    <ul className="support-files" aria-label="Files">
      {files.map((file) => (
        <li key={file.id}>
          {OPENS.includes(file.contentType) ? (
            <a
              className="support-file"
              href={supportFileOpenPath(file.id)}
              target="_blank"
              rel="noreferrer"
            >
              <span className="support-file-name">{file.name}</span>
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          ) : (
            <a
              className="support-file"
              href={supportFileDownloadPath(file.id)}
              download={file.name}
            >
              <span className="support-file-name">{file.name}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

const OPENS = ['application/pdf', 'image/png', 'image/jpeg'];
