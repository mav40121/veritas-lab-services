// Receipt for shared/studyInstrumentNames.ts (2026-12-23, Lifepoint): two "Abbott Alinity c" analyzers with no nicknames became
// two columns named "Abbott Alinity c", one data key, so a value typed in one column showed (and was saved) in both.
//   npx tsx scripts/verify-veritacheck-instrument-names.mts
import {
  analyzerBaseName, analyzerColumnName, columnsForEdit, duplicateColumnName, instrumentNamesProblem, nameTaken, uniqueColumnName,
} from "../shared/studyInstrumentNames";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) failures++;
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const A1 = { instrument_name: "Abbott Alinity c", serial_number: "AC10001", map_name: "Core Lab" };
const A2 = { instrument_name: "Abbott Alinity c", serial_number: "AC10002", map_name: "Core Lab" };
const N1 = { instrument_name: "Abbott Alinity c", nickname: "Alinity East", serial_number: "AC10001" };
const N2 = { instrument_name: "Abbott Alinity c", nickname: "Alinity West", serial_number: "AC10002" };
const B1 = { instrument_name: "Abbott Alinity c", map_name: "Core Lab" };
const B2 = { instrument_name: "Abbott Alinity c", map_name: "Core Lab" };
const C1 = { instrument_name: "Abbott Alinity c", map_name: "Core Lab" };
const C2 = { instrument_name: "Abbott Alinity c", map_name: "Stat Lab" };

// The bug: the picker named a column by nickname or model only.
const oldName = (i: any) => (i.nickname ? `${i.nickname}, ${i.instrument_name}` : i.instrument_name);
check("before: two same-model analyzers with serials and no nickname got one name (one data key)", oldName(A1) === oldName(A2), oldName(A1));

// Serial numbers.
const a1 = analyzerColumnName(A1, []);
const a2 = analyzerColumnName(A2, [a1]);
check("serial numbers: each column names its analyzer's serial", a1 === "Abbott Alinity c (S/N AC10001)" && a2 === "Abbott Alinity c (S/N AC10002)", `${a1} | ${a2}`);
check("serial numbers: the two names differ", a1 !== a2);

// Nicknames win, with the model and serial in parentheses (M6, 2026-12-23: "nickname, model" read as two analyzers in a list).
const n1 = analyzerColumnName(N1, []), n2 = analyzerColumnName(N2, [n1]);
check("nicknames: \"nickname (model, S/N serial)\"", n1 === "Alinity East (Abbott Alinity c, S/N AC10001)" && n2 === "Alinity West (Abbott Alinity c, S/N AC10002)", `${n1} | ${n2}`);
const n3 = analyzerColumnName({ instrument_name: "Abbott Alinity c", nickname: "Alinity North", serial_number: null }, []);
check("a nickname with no serial: \"nickname (model)\"", n3 === "Alinity North (Abbott Alinity c)", n3);

// Neither: the second is still told apart.
const b1 = analyzerColumnName(B1, []), b2 = analyzerColumnName(B2, [b1]);
check("neither, same map: the second gets the map's name", b1 === "Abbott Alinity c" && b2 === "Abbott Alinity c (Core Lab)", `${b1} | ${b2}`);
const b3 = analyzerColumnName(B1, [b1, b2]);
check("neither, a third of the same: numbered", b3 === "Abbott Alinity c #2", b3);
const c1 = analyzerColumnName(C1, []), c2 = analyzerColumnName(C2, [c1]);
check("neither, two maps: the second carries its own map's name", c2 === "Abbott Alinity c (Stat Lab)", c2);

// Base name and taken.
check("base name with only a serial", analyzerBaseName({ instrument_name: "Sysmex XN-1000", serial_number: "11111" }) === "Sysmex XN-1000 (S/N 11111)");
check("taken: case and surrounding spaces aside", nameTaken("  abbott alinity C ", ["Abbott Alinity c"]));
check("taken: a different name is free", !nameTaken("Abbott Alinity c #2", ["Abbott Alinity c"]));

// Typed duplicates and added columns.
check("a typed name another column holds is taken (the page refuses it)", nameTaken("Instrument 1", ["Instrument 1", "Instrument 2"]));
check("an added column never repeats a name", uniqueColumnName("Instrument 3", ["Instrument 1", "Instrument 3"]) === "Instrument 3 #2");
check("a Run link with the same instrument twice gets two names", uniqueColumnName("Abbott Alinity c", ["Abbott Alinity c"]) === "Abbott Alinity c #2");

// The save check, client and server.
check("duplicate found in a study's columns", duplicateColumnName(["Abbott Alinity c", "Abbott Alinity c"]) === "Abbott Alinity c");
check("duplicate found case and spaces aside", duplicateColumnName(["Abbott Alinity c", " ABBOTT ALINITY C"]) !== null);
check("no duplicate in distinct columns", duplicateColumnName([a1, a2]) === null);
check("server: refuses a JSON list with a repeat", typeof instrumentNamesProblem(JSON.stringify(["X", "X"])) === "string");
check("server: refuses an array with a repeat", typeof instrumentNamesProblem(["X", "x "]) === "string");
check("server: takes distinct names, an absent list and bad JSON alike", instrumentNamesProblem(JSON.stringify([a1, a2])) === null && instrumentNamesProblem(undefined) === null && instrumentNamesProblem("not json") === null);

// A study saved with a repeat, read back for Edit: the repeat gets its own empty column; others keep their names.
const ed = columnsForEdit(["Abbott Alinity c", "Abbott Alinity c"]);
check("edit: a saved repeat becomes its own column", eq(ed.names, ["Abbott Alinity c", "Abbott Alinity c #2"]) && eq(ed.renamed, [{ from: "Abbott Alinity c", to: "Abbott Alinity c #2" }]), JSON.stringify(ed));
const ok = columnsForEdit(["Alinity East, Abbott Alinity c", "Alinity West, Abbott Alinity c"]);
check("edit: distinct saved names are kept as saved", eq(ok.names, ["Alinity East, Abbott Alinity c", "Alinity West, Abbott Alinity c"]) && ok.renamed.length === 0);
const three = columnsForEdit(["A", "B", "A", "A #2"]);
check("edit: a repeat never takes a name another saved column holds", eq(three.names.length, 4) && duplicateColumnName(three.names) === null, JSON.stringify(three.names));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
