import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  opensInTheBrowser,
  readFiles,
  SupportFileNotAccepted,
  SupportFileTooLarge,
} from '../../src/apps/support/attachment.js';
import { DOCX, PPTX, XLSX } from '../../src/core/storage/content-type.js';
import {
  A_DOCX,
  A_JPEG,
  A_PDF,
  A_PLAIN_ZIP,
  A_PNG,
  A_PPTX,
  A_PROGRAM,
  AN_XLSX,
} from '../support/sample-files.js';

/** What may be attached to a request, and under what name. #324, Support SRS SUP 41. */

const typeOf = (name: string, content: Buffer) => readFiles([{ name, content }])[0].contentType;
const nameOf = (name: string) => readFiles([{ name, content: A_PDF }])[0].name;

describe('what may be attached', () => {
  it.each([
    ['a PDF', 'form.pdf', A_PDF, 'application/pdf'],
    ['a Word document', 'form.docx', A_DOCX, DOCX],
    ['a workbook', 'list.xlsx', AN_XLSX, XLSX],
    ['a deck', 'talk.pptx', A_PPTX, PPTX],
    ['a PNG', 'screen.png', A_PNG, 'image/png'],
    ['a JPG', 'photo.jpg', A_JPEG, 'image/jpeg'],
    ['a log', 'VPN.LOG', Buffer.from('09:14 dropped\r\n'), 'text/plain'],
    ['a text file', 'notes.txt', Buffer.from('Café, ₵40\n'), 'text/plain'],
    ['a CSV', 'list.csv', Buffer.from('a,b\n1,2\n'), 'text/plain'],
  ])('takes %s', (_what, name, content, type) => {
    expect(typeOf(name, content)).toBe(type);
  });

  it('goes by the bytes and not the name (SUP 41)', () => {
    expect(typeOf('screen.exe', A_PNG)).toBe('image/png');
  });

  it.each([
    ['a program', 'setup.exe', A_PROGRAM],
    ['a program renamed as a picture', 'screen.png', A_PROGRAM],
    ['a program renamed as a document', 'invoice.pdf', A_PROGRAM],
    ['a program renamed as a log', 'vpn.log', A_PROGRAM],
    ['a zip', 'logs.zip', A_PLAIN_ZIP],
    ['a zip renamed as a document', 'logs.docx', A_PLAIN_ZIP],
    ['a batch file', 'fix.bat', Buffer.from('@echo off\r\ndel *.*\r\n')],
    ['a script', 'fix.ps1', Buffer.from('Remove-Item *\r\n')],
    ['a web page', 'page.html', Buffer.from('<script>1</script>')],
    ['a script with a text name before its real one', 'fix.txt.ps1', Buffer.from('Remove-Item *')],
    ['text with no ending', 'notes', Buffer.from('Notes.')],
  ])('refuses %s', (_what, name, content) => {
    expect(() => typeOf(name, content)).toThrow(SupportFileNotAccepted);
  });

  it('takes 10 MB and nothing over it', () => {
    const large = Buffer.concat([A_PDF, Buffer.alloc(MAX_FILE_BYTES - A_PDF.byteLength)]);

    expect(typeOf('a.pdf', large)).toBe('application/pdf');
    expect(() => typeOf('a.pdf', Buffer.concat([large, Buffer.alloc(1)]))).toThrow(
      SupportFileTooLarge,
    );
  });

  it('refuses an empty file and more than five, saying what to do', () => {
    expect(() => typeOf('a.pdf', Buffer.alloc(0))).toThrow(
      '“a.pdf” is empty. Choose another file.',
    );

    const files = Array.from({ length: MAX_FILES + 1 }, () => ({ name: 'a.pdf', content: A_PDF }));
    expect(readFiles(files.slice(1))).toHaveLength(MAX_FILES);
    expect(() => readFiles(files)).toThrow(
      'Attach up to 5 files at once. The rest can go in another message.',
    );
  });
});

describe('the name a file is kept under', () => {
  it('is a label and never a path', () => {
    expect(nameOf('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(nameOf('C:\\Users\\me\\form.pdf')).toBe('form.pdf');
    expect(nameOf(' form\r\n.pdf ')).toBe('form.pdf');
    expect(nameOf('Café (2).pdf')).toBe('Café (2).pdf');
  });

  it('must be there, and no longer than its column', () => {
    for (const name of ['', '  ', '..', 'folder/']) {
      expect(() => nameOf(name)).toThrow('One of the files has no name.');
    }
    expect(nameOf('x'.repeat(255))).toHaveLength(255);
    expect(() => nameOf('x'.repeat(256))).toThrow('up to 255 characters');
  });
});

describe('what a browser is let show', () => {
  it('is a PDF or a picture, and nothing else', () => {
    for (const type of ['application/pdf', 'image/png', 'image/jpeg']) {
      expect(opensInTheBrowser(type)).toBe(true);
    }
    for (const type of ['text/plain', 'text/html', 'image/svg+xml', DOCX, XLSX, PPTX]) {
      expect(opensInTheBrowser(type)).toBe(false);
    }
  });
});
