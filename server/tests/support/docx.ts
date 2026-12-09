import { inflateRawSync } from 'node:zlib';

/** The files inside a Word document, which is a zip, by name: only what a test needs to read. */
export function partsOf(docx: Buffer): Map<string, string> {
  const parts = new Map<string, string>();

  /* The list of them, at the end, found by its closing record. */
  const end = docx.lastIndexOf(Buffer.from('PK\u0005\u0006', 'latin1'));
  let at = docx.readUInt32LE(end + 16);
  for (let left = docx.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [name, extra, comment] = [28, 30, 32].map((offset) => docx.readUInt16LE(at + offset));
    const file = docx.readUInt32LE(at + 42);
    const starts = file + 30 + docx.readUInt16LE(file + 26) + docx.readUInt16LE(file + 28);
    const bytes = docx.subarray(starts, starts + docx.readUInt32LE(at + 20));

    parts.set(
      docx.toString('utf8', at + 46, at + 46 + name),
      (docx.readUInt16LE(at + 10) === 0 ? bytes : inflateRawSync(bytes)).toString('utf8'),
    );
    at += 46 + name + extra + comment;
  }

  return parts;
}

/** A Word document's paragraphs, each as the words in it. */
export function paragraphsOf(docx: Buffer): string[] {
  const body = partsOf(docx).get('word/document.xml') ?? '';

  return [...body.matchAll(/<w:p>.*?<\/w:p>/gs)].map(([paragraph]) =>
    [...paragraph.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(([, words]) => words).join(''),
  );
}
