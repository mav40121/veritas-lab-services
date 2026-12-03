// tests/integration/sweepText.ts
//
// The text a route sweep searches for a name that must not show. A zip, Word (.docx) or Excel (.xlsx) response is
// compressed, so its raw bytes are noise: VeritaDC's starter bundle (templates/bundle.zip) once read as "ZQ-Q" in its
// compressed bytes, 2 downloads in 60, and failed staff-own-competency-data check 36 with nobody's name in it. Such a
// response is unpacked, nested archives too (a .docx inside the bundle), and only the entries' names and their text
// are searched. An entry holding a NUL byte is an image or other binary file, never text, and is left out. Anything
// else is searched as the text it is, exactly what fetch's r.text() gives (so a JSON body still parses).
// A PDF is still searched as its raw bytes: no PDF text library is in package.json (pdf-lib writes PDFs and reads no
// text), so a sweep can neither find a name drawn in a compressed PDF stream nor be sure it isn't there.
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
  return new TextDecoder().decode(body);
}

/** The control each sweep runs: `sample` written inside a .docx inside a zip must be found once unpacked (and isn't in the
 *  compressed bytes), and `sample` in an archive's bytes but in no text entry (an image) must not match. */
export async function sweepTextControls(pattern: RegExp, sample: string): Promise<{ findsInside: boolean; ignoresBytes: boolean; detail: string }> {
  const JSZip = (await import("jszip")).default;
  const docx = new JSZip();
  docx.file("word/document.xml", `<w:document><w:body><w:p><w:r><w:t>Observer: ${sample}</w:t></w:r></w:p></w:body></w:document>`);
  const named = new JSZip();
  named.file("README.txt", "Starter documents.");
  named.file("VeritaDC_001_starter.docx", await docx.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  const namedZip: Buffer = await named.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const noise = new JSZip();
  noise.file("README.txt", "Starter documents.");
  noise.file("word/media/image1.png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]), Buffer.from(sample), Buffer.from([0x00])]));
  const noiseZip: Buffer = await noise.generateAsync({ type: "nodebuffer", compression: "STORE" });
  const namedText = await sweepText(namedZip, "application/zip"), noiseText = await sweepText(noiseZip, "application/zip");
  return {
    findsInside: pattern.test(namedText) && !pattern.test(namedZip.toString("latin1")),
    ignoresBytes: pattern.test(noiseZip.toString("latin1")) && !pattern.test(noiseText),
    detail: `${namedText.slice(0, 60)} / ${noiseText.slice(0, 60)}`.replace(/\s+/g, " "),
  };
}
