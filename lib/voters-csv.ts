import { describeChoice } from "./voting";
import type { Vote, VotingSystem } from "./types";

/**
 * The voter list of one proposal as CSV, for a reviewer outside the portal.
 *
 * It exists for the manual duplicate check: Redbelly can see which wallets
 * sit under one KYC identity and we cannot, so the DAO sends them the voters
 * of a binding proposal and they say which addresses are the same person.
 * That is why the full address comes first and is never shortened, and why a
 * Self binding is a column of its own: a bound wallet is already one person,
 * one vote, so the reviewer can skip it.
 *
 * Display names are self-signed and anyone can claim any name, so the column
 * is labelled as what the voter calls themselves and the address beside it is
 * what identifies them.
 */

export const VOTERS_CSV_COLUMNS = [
  "address",
  "display_name_self_chosen",
  "choice",
  "voting_power",
  "voted_at_utc",
  "self_verified",
  "receipt_ipfs_cid",
] as const;

/**
 * Quote one CSV field.
 *
 * Every field is quoted, which settles commas, quotes and newlines in one
 * rule. A leading `= + - @`, tab or carriage return is prefixed with an
 * apostrophe: spreadsheet apps run such a cell as a formula, and display names
 * and choice labels are text other people chose. Numbers go through
 * `csvNumber`, not here, so a negative power is never mangled.
 */
export function csvField(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function csvNumber(value: number): string {
  return Number.isFinite(value) ? String(value) : "";
}

export function votersCsv(
  votes: Vote[],
  system: VotingSystem,
  choices: string[],
  names: Record<string, string | undefined> = {}
): string {
  // Oldest first: the order ballots arrived in is part of what a reviewer
  // reads, and it does not shift when someone changes their profile.
  const ordered = [...votes].sort((a, b) =>
    a.created_at.localeCompare(b.created_at)
  );

  const rows = ordered.map((vote) =>
    [
      csvField(vote.voter),
      csvField(names[vote.voter.toLowerCase()]?.trim() ?? ""),
      csvField(describeChoice(system, vote.choice, choices)),
      csvNumber(vote.voting_power),
      csvField(vote.created_at),
      csvField(vote.identity_key ? "yes" : "no"),
      csvField(vote.source_receipt ?? ""),
    ].join(",")
  );

  // CRLF and a byte-order mark, so Excel opens it as UTF-8 and names in any
  // script survive the round trip.
  return "﻿" + [VOTERS_CSV_COLUMNS.join(","), ...rows].join("\r\n") + "\r\n";
}

/** A file name a reviewer can tell apart from the next proposal's list. */
export function votersCsvFileName(proposalId: string, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return `voters-${slug || "proposal"}-${proposalId.slice(0, 8)}.csv`;
}
