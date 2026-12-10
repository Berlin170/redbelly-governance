import type { VotingStrategy, VotingSystem } from "@/lib/types";

/**
 * Reads a proposal handed over by the DAO website's proposal builder
 * (redbellydao.network/dao/propose), so the proposer doesn't have to copy and paste it.
 *
 * The builder opens /create#draft=<payload>. A URL fragment never reaches a server, so the
 * draft goes from the proposer's browser straight into this form. Nothing is trusted from it:
 * it only fills fields the proposer can see and change, and they still run the check and sign.
 *
 * Payload: "d1." + base64url(deflate-raw(JSON)), or "j1." + base64url(JSON) from a browser
 * without CompressionStream. JSON, version 1:
 *   { v: 1, from, title, body, votingSystem, strategy, days, choices?, discussion? }
 *
 * `discussion` is the signed receipt of the proposal's public discussion on the DAO website. It is
 * only carried through to publishing, where lib/discussion.ts checks it on the server.
 */

export interface HandoffDraft {
  title: string;
  body: string;
  votingSystem?: VotingSystem;
  strategy?: VotingStrategy;
  days?: number;
  choices?: string[];
  discussion?: string;
}

/** A discussion receipt's dates and link, read WITHOUT checking the signature: for display only. */
export interface DiscussionInfo {
  id: string;
  url: string;
  version: number;
  openedAt: string;
  changedAt: string;
}

export function peekDiscussion(token: string): DiscussionInfo | null {
  const m = token.match(/^r1\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/);
  if (!m) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromBase64Url(m[1])));
    return p && p.v === 1 && typeof p.openedAt === "string" && typeof p.url === "string" ? p : null;
  } catch {
    return null;
  }
}

const SYSTEMS: VotingSystem[] = ["single-choice", "approval", "weighted", "quadratic", "ranked-choice", "copeland", "one-person-one-vote"];
const STRATEGIES: VotingStrategy[] = ["native-balance", "verified-identity"];
const MAX_TITLE = 200;
const MAX_BODY = 100_000;

function fromBase64Url(s: string): Uint8Array {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

export async function readHandoff(hash: string): Promise<HandoffDraft | null> {
  const m = hash.match(/(?:^#|&)draft=([dj]1\.[A-Za-z0-9_-]+)/);
  if (!m) return null;
  const [kind, data] = [m[1].slice(0, 2), m[1].slice(3)];
  try {
    const bytes = fromBase64Url(data);
    const json =
      kind === "d1"
        ? await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text()
        : new TextDecoder().decode(bytes);
    const r = JSON.parse(json) as Record<string, unknown>;
    if (r.v !== 1 || typeof r.title !== "string" || typeof r.body !== "string") return null;
    const days = Number(r.days);
    const choices = Array.isArray(r.choices)
      ? r.choices.filter((c): c is string => typeof c === "string" && c.trim() !== "").slice(0, 20).map((c) => c.slice(0, 100))
      : undefined;
    return {
      title: r.title.slice(0, MAX_TITLE),
      body: r.body.slice(0, MAX_BODY),
      votingSystem: SYSTEMS.includes(r.votingSystem as VotingSystem) ? (r.votingSystem as VotingSystem) : undefined,
      strategy: STRATEGIES.includes(r.strategy as VotingStrategy) ? (r.strategy as VotingStrategy) : undefined,
      days: Number.isInteger(days) && days >= 1 && days <= 30 ? days : undefined,
      choices: choices && choices.length >= 2 ? choices : undefined,
      discussion: typeof r.discussion === "string" && /^r1\.[A-Za-z0-9_.-]+$/.test(r.discussion) && r.discussion.length < 4000 ? r.discussion : undefined,
    };
  } catch {
    return null;
  }
}
