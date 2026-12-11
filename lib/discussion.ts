import { createPublicKey, verify } from "crypto";
import { contentHash } from "./screening";

/**
 * The 5-day discussion rule.
 *
 * A proposal is discussed in public for DISCUSSION_MIN_DAYS (default 5) before it can be published
 * here. The discussion happens on a page on the DAO website (redbellydao.network/dao/discussions/…),
 * whose server stamps the opening time and hands the author a signed receipt:
 *
 *   r1.<base64url(JSON payload)>.<base64url(Ed25519 signature over "r1.<payload>")>
 *   payload: { v: 1, id, url, hash, version, openedAt, changedAt }
 *
 * At publish this checks, with the DAO site's pinned public key (DAO_DISCUSSION_PUBLIC_KEY, base64
 * SPKI DER, from https://<dao site>/api/discussions/key):
 *   - the signature, so nobody can write their own start date;
 *   - that `hash` is contentHash(title, body) of the exact text being published, so a proposal
 *     can't be discussed as one thing and published as another;
 *   - that `openedAt` is at least the minimum number of days ago, by this server's clock.
 * The receipt's discussion id is stored on the proposal with a unique index, so one discussion
 * can back one proposal only.
 *
 * Off unless REQUIRE_DISCUSSION=1 (and a key is set): then the portal behaves exactly as before.
 * Space admins may publish without a receipt, like the 11-point check's override, and it shows
 * because such a proposal has no discussion_id.
 */

export const DISCUSSION_MIN_DAYS = Math.max(0, Number(process.env.DISCUSSION_MIN_DAYS ?? 5) || 0);

export function discussionRequired(): boolean {
  return process.env.REQUIRE_DISCUSSION === "1" && !!process.env.DAO_DISCUSSION_PUBLIC_KEY;
}

export interface DiscussionReceipt {
  id: string;
  url: string;
  hash: string;
  version: number;
  openedAt: string;
  changedAt: string;
}

type Result = { ok: true; receipt: DiscussionReceipt } | { ok: false; error: string };

export function verifyDiscussion(token: unknown, title: string, body: string, now = Date.now()): Result {
  const keyB64 = process.env.DAO_DISCUSSION_PUBLIC_KEY;
  if (!keyB64) return { ok: false, error: "Discussion receipts are not set up on this portal." };
  const m = typeof token === "string" ? token.match(/^(r1\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/) : null;
  if (!m) return { ok: false, error: "This proposal has no record of a public discussion. Open it for discussion on the DAO website first." };
  try {
    const key = createPublicKey({ key: Buffer.from(keyB64, "base64"), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(m[1]), key, Buffer.from(m[2], "base64url"))) {
      return { ok: false, error: "The discussion record doesn't check out. Send the proposal again from its discussion page." };
    }
    const p = JSON.parse(Buffer.from(m[1].slice(3), "base64url").toString("utf8")) as DiscussionReceipt & { v: number };
    if (p.v !== 1 || typeof p.id !== "string" || typeof p.hash !== "string" || typeof p.openedAt !== "string") {
      return { ok: false, error: "The discussion record is in a format this portal doesn't know." };
    }
    if (p.hash !== contentHash(title, body)) {
      return {
        ok: false,
        error: "This text isn't the version on the discussion page. Make the change there, then send it here again.",
      };
    }
    const opened = Date.parse(p.openedAt);
    const readyAt = opened + DISCUSSION_MIN_DAYS * 86_400_000;
    if (!Number.isFinite(opened) || now < readyAt) {
      return {
        ok: false,
        error: `Proposals are discussed for ${DISCUSSION_MIN_DAYS} days before a vote. This one can be published from ${new Date(readyAt).toUTCString()}.`,
      };
    }
    return { ok: true, receipt: { id: p.id, url: p.url, hash: p.hash, version: p.version, openedAt: p.openedAt, changedAt: p.changedAt } };
  } catch {
    return { ok: false, error: "The discussion record couldn't be read." };
  }
}
