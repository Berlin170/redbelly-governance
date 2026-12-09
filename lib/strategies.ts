import type { VotingStrategy } from "./types";

/**
 * The voting-power strategies, in words a member can read.
 *
 * Shared by the create form, the proposal Details tab and the counting page,
 * so the three can never describe the same strategy three different ways.
 * The hints must match what lib/voting-power.ts actually does: "RBNT
 * balance" once said wallet balance only while the code also counted stake.
 */
export const STRATEGIES: {
  value: VotingStrategy;
  label: string;
  hint: string;
}[] = [
  {
    value: "native-balance",
    label: "RBNT balance",
    hint: "Voting power equals the RBNT in the wallet plus the RBNT it has staked in the Reddex pools, read at the snapshot block.",
  },
  {
    value: "erc20-balance",
    label: "Token balance",
    hint: "Voting power equals an ERC-20 balance at the snapshot block.",
  },
  {
    value: "verified-identity",
    label: "Verified identity",
    hint: "Every identity-verified address gets exactly one vote.",
  },
];

export function strategyLabel(strategy: VotingStrategy): string {
  return STRATEGIES.find((s) => s.value === strategy)?.label ?? strategy;
}

/** Public source of the counting code, so every claim on the site links to the line that makes it true. */
export const SOURCE_REPO = "https://github.com/Berlin170/redbelly-governance";

export function sourceUrl(path: string): string {
  return `${SOURCE_REPO}/blob/main/${path}`;
}
