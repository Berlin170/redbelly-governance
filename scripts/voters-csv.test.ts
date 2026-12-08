/**
 * Voter list CSV tests. Run with:  npm run test
 *
 * The file goes to Redbelly so they can say which wallets share one KYC
 * identity. A wrong address, a row in the wrong column or a display name that
 * runs as a spreadsheet formula would each send them a list that misleads, so
 * these pin the parts a reviewer relies on.
 */

import {
  csvField,
  votersCsv,
  votersCsvFileName,
  VOTERS_CSV_COLUMNS,
} from "../lib/voters-csv";
import type { Vote } from "../lib/types";

let failures = 0;
let checks = 0;

function check(label: string, actual: unknown, expected: unknown) {
  checks++;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
    return;
  }
  failures++;
  console.log(`  FAIL  ${label}\n          got  ${a}\n          want ${e}`);
}

function vote(over: Partial<Vote>): Vote {
  return {
    id: "v",
    proposal_id: "p",
    voter: "0x94E967D5ec02701016E67452aF12d331aA06f819",
    choice: 1,
    voting_power: 1,
    reason: null,
    signature: null,
    signed_at: null,
    identity_key: null,
    created_at: "2026-12-08T10:00:00Z",
    source_receipt: null,
    ...over,
  };
}

/** Split the CSV into rows without the BOM and trailing newline. */
function rows(csv: string) {
  return csv.replace(/^﻿/, "").replace(/\r\n$/, "").split("\r\n");
}

console.log("\nfields");
{
  check("plain text is quoted", csvField("Yes"), '"Yes"');
  check("quotes are doubled", csvField('say "hi"'), '"say ""hi"""');
  check("commas stay inside one field", csvField("a, b"), '"a, b"');
  check("a formula is defused", csvField("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  check("a leading plus is defused", csvField("+1"), `"'+1"`);
  check("a leading minus is defused", csvField("-1"), `"'-1"`);
  check("a leading at is defused", csvField("@SUM"), `"'@SUM"`);
  check("an equals sign later is left alone", csvField("a=b"), '"a=b"');
}

console.log("\nfile");
{
  const A = "0x94E967D5ec02701016E67452aF12d331aA06f819";
  const B = "0xd8947Fcb0F539e763eA939dbF9E9C6F48A259194";
  const csv = votersCsv(
    [
      vote({ voter: B, choice: 2, voting_power: 35110.5, created_at: "2026-12-08T10:05:00Z", identity_key: "bind-1", source_receipt: "bafyB" }),
      vote({ voter: A, choice: 1, voting_power: 16755, created_at: "2026-12-08T10:01:00Z" }),
    ],
    "single-choice",
    ["For", "Against"],
    { [A.toLowerCase()]: "=cmd" }
  );
  const r = rows(csv);

  check("starts with a byte-order mark for Excel", csv.charCodeAt(0), 0xfeff);
  check("header row", r[0], VOTERS_CSV_COLUMNS.join(","));
  check("one row per ballot", r.length, 3);
  check("oldest ballot first", r[1].startsWith(`"${A}"`), true);
  check(
    "full address, defused name, choice label, power, time, unbound",
    r[1],
    `"${A}","'=cmd","For",16755,"2026-12-08T10:01:00Z","no",""`
  );
  check(
    "a Self-bound ballot says so and carries its receipt",
    r[2],
    `"${B}","","Against",35110.5,"2026-12-08T10:05:00Z","yes","bafyB"`
  );
  check("no ballots is just the header", rows(votersCsv([], "single-choice", [])), [
    VOTERS_CSV_COLUMNS.join(","),
  ]);
}

console.log("\nfile name");
{
  check(
    "title slug plus the id prefix",
    votersCsvFileName("f832b2b9-18fd-4d65", "Proposal Resubmission Policy"),
    "voters-proposal-resubmission-policy-f832b2b9.csv"
  );
  check(
    "a title with no letters still names the file",
    votersCsvFileName("abcdef12-0000", "!!!"),
    "voters-proposal-abcdef12.csv"
  );
}

console.log(
  failures === 0
    ? `\n${checks} checks passed.\n`
    : `\n${failures} of ${checks} checks FAILED.\n`
);

process.exit(failures === 0 ? 0 : 1);
