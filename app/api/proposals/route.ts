import { NextRequest, NextResponse, after } from "next/server";
import { verifyTypedData, getAddress } from "viem";
import { supabaseAdmin } from "@/lib/supabase";
import { isMissingColumn, isMissingTable } from "@/lib/pg-errors";
import { findPassingScreening, screeningEnabled } from "@/lib/screening";
import { discussionRequired, verifyDiscussion, type DiscussionReceipt } from "@/lib/discussion";
import { pinAndRecord } from "@/lib/ipfs";
import { proposalReceipt } from "@/lib/receipts";
import { domain, proposalTypes } from "@/lib/eip712";
import { currentBlock, getVotingPower } from "@/lib/voting-power";
import { LIMITS, dayAgo, PROPOSAL_THRESHOLD } from "@/lib/limits";
import { VOTING_SYSTEMS } from "@/lib/voting";
import { resultsFor } from "@/lib/results";
import { personhoodEnabled } from "@/lib/personhood-config";
import type { Proposal, Vote } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * How long the CDN may serve this list without asking us again.
 *
 * Building it costs two round trips — every proposal in the space, then every
 * ballot in it — and then a tally per proposal. That was about two seconds of
 * server time on every single visit, paid again for each visitor, to produce a
 * page that changes when someone opens a proposal or casts a vote. Neither
 * happens thirty times a minute in a DAO.
 *
 * Thirty seconds is not a number picked for feel: `useProposals` already sets
 * `staleTime: 30_000`, so the client had long since decided a half-minute-old
 * list was current enough. This makes the CDN agree with it rather than
 * rebuilding from scratch behind a client that was not going to look.
 *
 * The one person who would notice staleness is whoever just published a
 * proposal, and they never see this list — `/create` redirects them to
 * `/proposal/{id}`, which is not cached. Same for voting: the detail endpoint
 * stays uncached, so a ballot always shows up the moment it is counted.
 */
const LIST_CACHE = "public, s-maxage=30, stale-while-revalidate=60";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const space = params.get("space") ?? process.env.NEXT_PUBLIC_SPACE_ID!;
  const db = supabaseAdmin();

  /*
    Filters, for callers that do not want the whole history.

    The site itself always wants everything — it has filter chips of its own and
    switching between them should not cost a round trip. A bot polling for
    something to announce is the opposite case: it wants the few proposals it
    has not seen, and the unfiltered list is now ~170 KB of which all but a
    fraction is the 31 imported Snapshot proposals, re-sent every poll and
    growing with every vote cast.

      ?open=1              currently accepting ballots
      ?since=<ISO 8601>    opened after that instant
      ?source=native|snapshot

    They narrow the database query rather than the response, so a filtered call
    also skips loading and tallying the ballots it excluded. Each combination is
    a distinct URL and so gets its own CDN entry, which is exactly right: a
    poller hitting the same filter every minute is served from the edge.
  */
  const now = new Date().toISOString();
  const source = params.get("source");

  if (source && source !== "native" && source !== "snapshot") {
    return NextResponse.json(
      { error: "source must be 'native' or 'snapshot'." },
      { status: 400 }
    );
  }

  let since: string | null = null;
  if (params.has("since")) {
    const raw = params.get("since")!;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return NextResponse.json(
        { error: "since must be an ISO 8601 timestamp." },
        { status: 400 }
      );
    }
    since = parsed.toISOString();
  }

  let query = db
    .from("proposals")
    .select("*")
    .eq("space_id", space)
    .order("created_at", { ascending: false });

  // Absent, "0" and "false" all mean "do not filter", so a bot that always
  // sends the parameter can turn it off without dropping it from the URL.
  const openParam = params.get("open");
  if (openParam !== null && openParam !== "0" && openParam !== "false") {
    query = query.lte("start_at", now).gt("end_at", now);
  }
  if (since) query = query.gt("created_at", since);
  if (source) query = query.eq("source", source);

  const { data, error } = await query;

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const proposals = (data ?? []) as Proposal[];
  if (proposals.length === 0) {
    return NextResponse.json({ proposals: [] }, { headers: { "Cache-Control": LIST_CACHE } });
  }

  // One read for every ballot in the space rather than a query per proposal.
  // At DAO scale (hundreds of votes) this is cheaper than the round trips.
  const ids = proposals.map((p) => p.id);
  const withKeys = await db
    .from("votes")
    .select("proposal_id, voter, choice, voting_power, identity_key")
    .in("proposal_id", ids);
  let voteRows = withKeys.data;

  // identity_key arrives with migration 012. Until then, count by address as
  // before rather than showing every proposal with no votes at all.
  if (withKeys.error && isMissingColumn(withKeys.error)) {
    const plain = await db
      .from("votes")
      .select("proposal_id, voter, choice, voting_power")
      .in("proposal_id", ids);
    voteRows = plain.data as typeof voteRows;
  }

  const byProposal = new Map<string, Vote[]>();
  for (const v of (voteRows ?? []) as Vote[]) {
    const list = byProposal.get(v.proposal_id);
    if (list) list.push(v);
    else byProposal.set(v.proposal_id, [v]);
  }

  const enriched = proposals.map((p) => {
    const votes = byProposal.get(p.id) ?? [];
    return {
      ...p,
      vote_count: p.source_vote_count ?? votes.length,
      results: resultsFor(p, votes),
    };
  });

  // Only the successful list is cached. An error must not be, or one bad
  // minute at the database would be served to everyone for the next thirty
  // seconds after it had already recovered.
  return NextResponse.json(
    { proposals: enriched },
    { headers: { "Cache-Control": LIST_CACHE } }
  );
}

export async function POST(req: NextRequest) {
  try {
    const { message, signature, discussion } = await req.json();

    const valid = await verifyTypedData({
      address: message.from,
      domain,
      types: proposalTypes,
      primaryType: "Proposal",
      message: {
        ...message,
        start: BigInt(message.start),
        end: BigInt(message.end),
        timestamp: BigInt(message.timestamp),
      },
      signature,
    });

    if (!valid) {
      return NextResponse.json({ error: "Signature does not match author." }, { status: 401 });
    }

    const choices: string[] = JSON.parse(message.choices);
    if (!Array.isArray(choices) || choices.length < 2) {
      return NextResponse.json({ error: "A proposal needs at least two choices." }, { status: 400 });
    }
    if (choices.length > LIMITS.maxChoices) {
      return NextResponse.json({ error: "Too many choices." }, { status: 400 });
    }

    if (message.title.length > LIMITS.titleChars) {
      return NextResponse.json({ error: "Title is too long." }, { status: 400 });
    }
    if (message.body.length > LIMITS.bodyChars) {
      return NextResponse.json({ error: "Body is too long." }, { status: 400 });
    }
    if (choices.some((c) => typeof c !== "string" || c.length > LIMITS.choiceChars)) {
      return NextResponse.json({ error: "A choice is too long." }, { status: 400 });
    }

    // Spam ceilings. Imported history is excluded (signature is null on it),
    // so a bulk import cannot exhaust the day's allowance for real authors.
    const db0 = supabaseAdmin();
    const since = dayAgo();

    const { count: authorToday } = await db0
      .from("proposals")
      .select("id", { count: "exact", head: true })
      .eq("author", getAddress(message.from))
      .not("signature", "is", null)
      .gte("created_at", since);

    if ((authorToday ?? 0) >= LIMITS.perAuthorPerDay) {
      return NextResponse.json(
        { error: `This address has already opened ${LIMITS.perAuthorPerDay} proposals today. Try again tomorrow.` },
        { status: 429 }
      );
    }

    const { count: spaceToday } = await db0
      .from("proposals")
      .select("id", { count: "exact", head: true })
      .eq("space_id", message.space)
      .not("signature", "is", null)
      .gte("created_at", since);

    if ((spaceToday ?? 0) >= LIMITS.perSpacePerDay) {
      return NextResponse.json(
        { error: "This space has reached its proposal limit for today." },
        { status: 429 }
      );
    }
    if (!VOTING_SYSTEMS.some((s) => s.value === message.votingSystem)) {
      return NextResponse.json({ error: "Unknown voting system." }, { status: 400 });
    }

    const start = Number(message.start);
    const end = Number(message.end);
    if (end <= start) {
      return NextResponse.json({ error: "Voting must close after it opens." }, { status: 400 });
    }

    // An identity quorum counts the people who voted, and that count is only
    // a count of *verified* people if every ballot had to pass the gate to be
    // cast. Without `requireVerified` the same number is a count of addresses,
    // which is the thing this threshold exists to stop being mistaken for a
    // headcount. Refused rather than silently counted, because a proposal that
    // displayed "12 verified voters" about twelve unchecked wallets would be
    // making a claim the portal cannot support.
    const identityQuorum = Number(message.identityQuorum ?? 0);
    if (!Number.isFinite(identityQuorum) || identityQuorum < 0) {
      return NextResponse.json(
        { error: "Identity quorum must be zero or greater." },
        { status: 400 }
      );
    }
    // Strict one person, one vote stands on the Redbelly gate: a Self binding
    // says "this verified wallet is this person's only one", which says
    // nothing about a wallet that was never verified.
    const requireUnique = !!message.requireUnique;
    if (requireUnique && !personhoodEnabled) {
      return NextResponse.json(
        { error: "One person, one vote needs Self verification, which is not set up here." },
        { status: 400 }
      );
    }
    if (requireUnique && !message.requireVerified) {
      return NextResponse.json(
        { error: "One person, one vote needs identity-gated voting as well." },
        { status: 400 }
      );
    }

    if (identityQuorum > 0 && !message.requireVerified) {
      return NextResponse.json(
        {
          error:
            "An identity quorum needs identity-gated voting. Without the " +
            "gate there is no way to tell a verified voter from any other " +
            "address.",
        },
        { status: 400 }
      );
    }

    // Balances are read at this block for the whole vote, so buying tokens
    // after a proposal opens cannot buy voting power in it.
    let snapshotBlock: number | null = null;
    try {
      snapshotBlock = await currentBlock();
    } catch {
      snapshotBlock = null; // RPC unreachable — fall back to live balances
    }

    const { data: spaceRow } = await db0
      .from("spaces")
      .select("admins")
      .eq("id", message.space)
      .maybeSingle();
    const isAdmin = (spaceRow?.admins ?? [])
      .map((a: string) => a.toLowerCase())
      .includes(message.from.toLowerCase());

    // The 11-point check. The text being signed has to be text that passed,
    // matched by hash, so a draft cannot pass and then be edited before it
    // goes to a vote. Space admins may publish without a pass: that is the
    // manual override for a check that got a proposal wrong, and it shows,
    // because such a proposal carries no screening_id.
    //
    // A missing table turns the gate off rather than closing the portal: with
    // nowhere to record a pass, nobody could ever earn one.
    let screeningId: string | null = null;
    let screeningGate = screeningEnabled();
    if (screeningGate) {
      try {
        const pass = await findPassingScreening(db0, message.space, message.title, message.body);
        screeningId = pass?.id ?? null;
      } catch (err) {
        if (!isMissingTable(err as { code?: string; message?: string })) throw err;
        screeningGate = false;
        console.warn(
          "[proposals] proposal_screenings is missing — the 11-point check is " +
            "OFF until supabase/migrations/011_proposal_screening.sql has been run."
        );
      }
      if (screeningGate && !screeningId && !isAdmin) {
        return NextResponse.json(
          {
            error:
              "This proposal has not passed the 11-point check. Run the check, " +
              "fix any flags, and publish the exact text that passed.",
          },
          { status: 403 }
        );
      }
    }

    // The 5-day discussion rule (lib/discussion.ts). A receipt is checked whenever one is sent, so
    // a proposal that went through a discussion records it even while the rule is off; with
    // REQUIRE_DISCUSSION=1 one is needed, except from a space admin (the same override as the
    // 11-point check, and it shows the same way: no discussion_id).
    let discussionReceipt: DiscussionReceipt | null = null;
    if (discussion || (discussionRequired() && !isAdmin)) {
      const checked = verifyDiscussion(discussion, message.title, message.body);
      if (checked.ok) discussionReceipt = checked.receipt;
      else if (discussionRequired() && !isAdmin) {
        return NextResponse.json({ error: checked.error }, { status: 403 });
      }
    }
    if (discussionReceipt) {
      const { count: used, error: usedError } = await db0
        .from("proposals")
        .select("id", { count: "exact", head: true })
        .eq("discussion_id", discussionReceipt.id);
      if (!usedError && (used ?? 0) > 0) {
        return NextResponse.json(
          { error: "This discussion has already gone to a vote. Each discussion can back one proposal." },
          { status: 409 }
        );
      }
    }

    // Proposal validation: hold a stake in the space, or be an admin of it.
    // Checked at the snapshot block like everything else, so an address cannot
    // borrow the threshold for the length of one transaction and hand it back.
    if (PROPOSAL_THRESHOLD > 0) {
      if (!isAdmin) {
        const held = await getVotingPower({
          voter: message.from,
          strategy: message.tokenAddress ? "erc20-balance" : "native-balance",
          tokenAddress: message.tokenAddress || null,
          blockNumber: snapshotBlock,
        });

        if (held < PROPOSAL_THRESHOLD) {
          return NextResponse.json(
            {
              error:
                `Opening a proposal requires ${PROPOSAL_THRESHOLD.toLocaleString()} RBNT. ` +
                `This address holds ${held.toLocaleString(undefined, {
                  maximumFractionDigits: 4,
                })}.`,
            },
            { status: 403 }
          );
        }
      }
    }

    const row: Record<string, unknown> = {
      space_id: message.space,
      author: getAddress(message.from),
      title: message.title,
      body: message.body,
      choices,
      voting_system: message.votingSystem,
      strategy: message.strategy,
      require_verified: !!message.requireVerified,
      token_address: message.tokenAddress || null,
      snapshot_block: snapshotBlock,
      quorum: Number(message.quorum ?? 0),
      identity_quorum: identityQuorum,
      start_at: new Date(start * 1000).toISOString(),
      end_at: new Date(end * 1000).toISOString(),
      signature,
      // The signed timestamp, kept for the same reason votes keep theirs:
      // re-verifying a published signature means rebuilding the payload it
      // covers, and `timestamp` is part of that payload. Without it the
      // signature on a proposal is a string nobody — including us — can check.
      signed_at: Number(message.timestamp),
    };
    if (screeningId) row.screening_id = screeningId;
    if (discussionReceipt) {
      row.discussion_id = discussionReceipt.id;
      row.discussion_url = discussionReceipt.url;
      row.discussion_opened_at = discussionReceipt.openedAt;
    }
    // Only sent when asked for, so a deployment that has not run migration
    // 012 keeps publishing every other proposal exactly as before.
    if (requireUnique) row.require_unique = true;

    const db = supabaseAdmin();
    let { data, error } = await db.from("proposals").insert(row).select().single();

    // A term the author asked for is never dropped to make the insert fit.
    // Publishing a strict vote as an ordinary one would count wallets the
    // author meant to exclude, so this refuses instead.
    if (error && isMissingColumn(error) && /require_unique/.test(error.message ?? "")) {
      return NextResponse.json(
        {
          error:
            "One person, one vote is not available until migration 012 has " +
            "been run. Publish without it, or ask an operator to run it.",
        },
        { status: 503 }
      );
    }

    // screening_id (011) is only sent when there is one, and there can only be
    // one once 011's table exists, so this is the rare deployment that ran the
    // table half of 011 and not the column half.
    // Without migration 014 the discussion columns are dropped, unless the rule is on: then a
    // proposal must not publish without the record that it was discussed.
    if (error && isMissingColumn(error) && /discussion_/.test(error.message ?? "")) {
      if (discussionRequired()) {
        return NextResponse.json(
          { error: "The discussion rule is on but migration 014 has not been run. Ask an operator to run it." },
          { status: 503 }
        );
      }
      delete row.discussion_id;
      delete row.discussion_url;
      delete row.discussion_opened_at;
      ({ data, error } = await db.from("proposals").insert(row).select().single());
    }

    if (error && isMissingColumn(error) && /screening_id/.test(error.message ?? "")) {
      delete row.screening_id;
      ({ data, error } = await db.from("proposals").insert(row).select().single());
    }

    // Two columns here arrive by hand-run migration, and this deployment may
    // be ahead of the SQL editor on either. Each is dropped in turn rather
    // than together, so a schema missing only one of them keeps the other.
    //
    // Order matters: identity_quorum (010) is the newer of the two, so a
    // deployment behind on both fails on it first.
    if (error && isMissingColumn(error)) {
      console.warn(
        "[proposals] identity_quorum is missing — identity quorums are OFF " +
          "until supabase/migrations/010_identity_quorum.sql has been run."
      );
      delete row.identity_quorum;
      ({ data, error } = await db.from("proposals").insert(row).select().single());
    }

    if (error && isMissingColumn(error)) {
      console.warn(
        "[proposals] signed_at is missing — IPFS receipts are OFF until " +
          "supabase/migrations/008_ipfs_receipts.sql has been run."
      );
      delete row.signed_at;
      ({ data, error } = await db.from("proposals").insert(row).select().single());
    }

    if (error) {
      // 23505 on proposals_signature_key: this exact payload has been posted
      // before. Proposals publish their signatures, so a replay is not an
      // overwrite but a duplicate filed under the original author's name.
      // The unique index is what refuses it; this only explains the refusal.
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "This proposal has already been posted." },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // After the response, for the same reason votes are: the proposal is
    // already open, and nothing about publishing a copy of it should be able
    // to stop it opening.
    const created = data;
    after(async () => {
      await pinAndRecord({
        table: "proposals",
        id: created.id,
        name: `proposal-${created.id}`,
        receipt: proposalReceipt(
          {
            from: message.from,
            space: message.space,
            title: message.title,
            body: message.body,
            choices: message.choices,
            votingSystem: message.votingSystem,
            strategy: message.strategy,
            requireVerified: !!message.requireVerified,
            start,
            end,
            timestamp: Number(message.timestamp),
          },
          signature,
          {
            proposal_id: created.id,
            snapshot_block: snapshotBlock,
            quorum: Number(message.quorum ?? 0),
            identity_quorum: identityQuorum,
            require_unique: requireUnique,
            created_at: created.created_at ?? null,
          }
        ),
        db,
      });
    });

    return NextResponse.json({ proposal: data }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not create the proposal.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
