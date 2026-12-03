// tests/integration/sweepText.ts
//
// The text a route sweep searches for a name that must not show. A zip, Word (.docx) or Excel (.xlsx) response is
// compressed, so its raw bytes are noise: VeritaDC's starter bundle (templates/bundle.zip) once read as "ZQ-Q" in its
// compressed bytes, 2 downloads in 60, and failed staff-own-competency-data check 36 with nobody's name in it. Such a
// response is unpacked, nested archives too (a .docx inside the bundle), and only the entries' names and their text
// are searched. An entry holding a NUL byte is an image or other binary file, never text, and is left out. Anything
// else is searched as the text it is.
const PK = [0x50, 0x4b, 0x03, 0x04];
const ARCHIVE_TYPE = /zip|officedocument|wordprocessingml|spreadsheetml/i;

const isZip = (buf: Buffer) => buf.length >= 4 && PK.every((b, i) => buf[i] === b);

async function entriesText(buf: Buffer, depth: number): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  const parts: string[] = [];
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name];
    parts.push(name);
    if (entry.dir) continue;
    const inner: Buffer = await entry.async("nodebuffer");
    if (isZip(inner) && depth < 3) parts.push(await entriesText(inner, depth + 1));
    else if (!inner.includes(0)) parts.push(inner.toString("utf8"));
  }
  return parts.join("\n");
}

/** What a sweep matches against: an archive's unpacked text, else the body as text (what fetch's r.text() gives). */
export async function sweepText(body: Buffer, contentType = ""): Promise<string> {
  if (isZip(body) || ARCHIVE_TYPE.test(contentType)) {
    try {
      return await entriesText(body, 0);
    } catch {
      // Said it was an archive and isn't one (an error body, say): search it as text.
    }
  }
  return body.toString("utf8");
}
