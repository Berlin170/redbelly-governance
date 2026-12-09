import type { Metadata } from "next";
import Link from "next/link";
import { PageHead } from "@/components/page-head";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  BOOTSTRAP_CONTRACTS_REGISTRY,
  REDBELLY_ACCESS_CONTRACT,
  CHAIN_ID,
  RPC_URL,
  explorerAddress,
} from "@/lib/chains";
import { stakingPools } from "@/lib/staking";
import { VOTING_SYSTEMS } from "@/lib/voting";
import { STRATEGIES, SOURCE_REPO, sourceUrl } from "@/lib/strategies";
import {
  AlertTriangle,
  Calculator,
  Code2,
  ExternalLink,
  Layers,
  ListChecks,
  Scale,
  UserCheck,
} from "lucide-react";

export const metadata: Metadata = {
  title: "How votes are counted",
  description:
    "Every rule this portal uses to decide who may vote, how much each vote weighs and how results are tallied, with links to the code.",
};

/**
 * The page that answers "how do I know the result is right?".
 *
 * The safety page covers what a voter signs. This one covers what happens
 * after: who is allowed to vote, how much each ballot weighs, and how ballots
 * become a result. Most of that is not standard Snapshot behaviour (staked
 * RBNT, the access-contract gate, Self personhood, the identity quorum), and
 * a rule nobody can look up is a rule nobody can check. So every section names
 * the source file that implements it, and the addresses and numbers are
 * imported from the code rather than retyped, so the page cannot drift.
 */

/** Extra detail per voting system, beyond the one-line description. */
const TALLY_DETAIL: Partial<Record<string, string>> = {
  weighted:
    "A voter's power is split in proportion to the shares they give each option. Shares of 2 and 1 send two thirds and one third.",
  quadratic:
    "Power is split as in weighted voting, then each option receives the square root of its portion. A wallet with 100 times the power counts for 10 times as much.",
  "ranked-choice":
    "Instant runoff. Each round counts every ballot for its highest-ranked option still standing. If no option has more than half, the weakest is eliminated and the round repeats.",
  copeland:
    "Every pair of options is compared. Winning a matchup scores 1, a draw 0.5. An option left off a ballot ranks below every option on it. Ties at the top go to the lower option number, so the order is reproducible.",
};

function Source({ path, label }: { path: string; label?: string }) {
  return (
    <a
      href={sourceUrl(path)}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
    >
      {label ?? path}
      <ExternalLink className="size-3" />
    </a>
  );
}

function Address({ value }: { value: string }) {
  return (
    <a
      href={explorerAddress(value)}
      target="_blank"
      rel="noreferrer"
      className="break-all font-mono text-xs text-primary hover:underline"
    >
      {value}
    </a>
  );
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="size-4 text-primary" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm leading-relaxed text-muted-foreground">
        {children}
      </CardContent>
    </Card>
  );
}

export default function CountingPage() {
  const pools = stakingPools();
  const accessContract = REDBELLY_ACCESS_CONTRACT[CHAIN_ID];
  const registry = BOOTSTRAP_CONTRACTS_REGISTRY[CHAIN_ID];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHead title="How votes are counted">
        Voting happens off-chain, so you should not have to take the result on
        trust. This page lists every rule the portal uses, including the ones
        that differ from standard Snapshot, and links each one to the code that
        applies it.
      </PageHead>

      <Section icon={ListChecks} title="What each proposal publishes">
        <p>
          Open any proposal and look at its{" "}
          <span className="font-medium text-foreground">Details</span> tab:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <span className="font-medium text-foreground">Strategy</span>: how
            voting power is measured (explained below).
          </li>
          <li>
            <span className="font-medium text-foreground">Snapshot block</span>:
            the block at which every balance, stake and identity check is read.
            It is fixed when the proposal is created, so buying, staking or
            verifying after that changes nothing for that vote.
          </li>
          <li>
            <span className="font-medium text-foreground">IPFS receipt</span>:
            the signed proposal, pinned where this site cannot change it.
            Every ballot gets a receipt too.
          </li>
        </ul>
        <p>
          The <span className="font-medium text-foreground">Votes</span> tab
          lets anyone download the full voter list as CSV: address, choice,
          voting power, time, Self status and the ballot&rsquo;s IPFS receipt.
        </p>
      </Section>

      <Section icon={Scale} title="How much each vote weighs">
        <ul className="space-y-3">
          {STRATEGIES.map((s) => (
            <li key={s.value}>
              <span className="font-medium text-foreground">{s.label}</span>{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {s.value}
              </code>
              <p className="mt-0.5">{s.hint}</p>
            </li>
          ))}
        </ul>

        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="font-medium text-foreground">
            Not standard Snapshot: staked RBNT counts
          </p>
          <p className="mt-1">
            Coins locked in a staking pool still belong to the holder. Leaving
            them out would give the least say to the members who committed
            the most. For each voter the portal reads{" "}
            <code className="text-xs">userInfo(address).amount</code> from
            these pools at the snapshot block and adds it to the wallet
            balance:
          </p>
          {pools.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {pools.map((p) => (
                <li key={p}>
                  <Address value={p} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2">No staking pools are configured right now.</p>
          )}
        </div>

        <p>
          Code: <Source path="lib/voting-power.ts" /> ·{" "}
          <Source path="lib/staking.ts" />
        </p>
      </Section>

      <Section icon={UserCheck} title="Who is allowed to vote">
        <p>
          A proposal can be open to any wallet, or limited to{" "}
          <span className="font-medium text-foreground">
            identity-verified wallets
          </span>
          . For a verified-only proposal, the portal reads Redbelly&rsquo;s own
          network access contract at the snapshot block, not a list this site
          keeps:
        </p>
        {accessContract && (
          <p>
            Access contract: <Address value={accessContract} />
            {registry && (
              <>
                {" "}
                (looked up through the registry at{" "}
                <Address value={registry} />)
              </>
            )}
          </p>
        )}
        <p>
          A wallet counts as verified when the contract allows it and it
          passed individual KYC. Wallets that are allowed only because they
          are registered business accounts are not counted as people. If the
          contract ever stops checking permissions, identity voting refuses to
          run rather than let everyone through.
        </p>

        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="font-medium text-foreground">
            Not standard Snapshot: one person, one vote with Self
          </p>
          <p className="mt-1">
            A proposal can be marked strict one-person-one-vote. Then only
            wallets verified with Self (a passport or ID scan that reveals no
            personal details) may vote. Each document can be linked to one
            wallet, so one person cannot vote with several wallets. The wallet
            must have been verified <em>before</em> the proposal was created.
          </p>
        </div>

        <p>
          Code: <Source path="lib/voting-power.ts" /> ·{" "}
          <Source path="lib/personhood.ts" /> ·{" "}
          <Source path="app/api/votes/route.ts" />
        </p>
      </Section>

      <Section icon={Calculator} title="How ballots become a result">
        <ul className="space-y-3">
          {VOTING_SYSTEMS.map((s) => (
            <li key={s.value}>
              <span className="font-medium text-foreground">{s.label}</span>
              <p className="mt-0.5">{s.description}</p>
              {TALLY_DETAIL[s.value] && (
                <p className="mt-0.5">{TALLY_DETAIL[s.value]}</p>
              )}
            </li>
          ))}
        </ul>
        <p>
          Proposals imported from Snapshot show the result Snapshot published,
          unchanged. Proposals created here are always tallied from their
          signed ballots.
        </p>
        <p>
          Code: <Source path="lib/voting.ts" /> ·{" "}
          <Source path="lib/results.ts" />
        </p>
      </Section>

      <Section icon={Layers} title="Quorums">
        <p>
          A proposal can set two thresholds, and must clear every one it sets:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <span className="font-medium text-foreground">Power quorum</span>:
            the total voting power cast. One large holder can clear this alone.
          </li>
          <li>
            <span className="font-medium text-foreground">
              Identity quorum
            </span>{" "}
            (not standard Snapshot): the number of different voters. Many
            small holders can clear this while moving little power, which is
            why the two are checked together.
          </li>
        </ul>
        <p>
          Verified-only proposals also show an advisory &ldquo;one vote per
          person&rdquo; count next to the real result. It never changes the
          outcome. It shows whether people and tokens agree.
        </p>
        <p>
          Code: <Source path="lib/voting.ts" /> ·{" "}
          <Source path="lib/identity.ts" />
        </p>
      </Section>

      <Section icon={AlertTriangle} title="Known limits">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            The proposal&rsquo;s author signs its title, choices, strategy and
            snapshot block. The identity quorum and the strict
            one-person-one-vote setting are stored by the portal but are not
            part of that signature.
          </li>
          <li>
            Voting power is measured by this server when a ballot arrives and
            stored with it. Anyone can re-measure it with the steps below.
          </li>
        </ul>
      </Section>

      <Section icon={Code2} title="Recount a result yourself">
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Download the voter list (CSV) from the proposal&rsquo;s Votes tab,
            and note the snapshot block from its Details tab.
          </li>
          <li>
            For each address, ask any Redbelly RPC node for its balance at
            that block (<code className="text-xs">eth_getBalance</code>). The
            portal uses <span className="break-all font-mono text-xs">{RPC_URL}</span>.
          </li>
          <li>
            For RBNT-balance proposals, add{" "}
            <code className="text-xs">userInfo(address)</code> from each
            staking pool above, read at the same block.
          </li>
          <li>
            Compare the total with the <code className="text-xs">voting_power</code>{" "}
            column, then tally the choices using the rules for that voting
            system.
          </li>
          <li>
            To check a ballot really came from its wallet, open its IPFS
            receipt and verify the EIP-712 signature. The exact message is on
            the{" "}
            <Link href="/safety" className="text-primary hover:underline">
              wallet safety page
            </Link>
            .
          </li>
        </ol>
        <p>
          All the code is open source:{" "}
          <a
            href={SOURCE_REPO}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            view on GitHub
            <ExternalLink className="size-3" />
          </a>
        </p>
      </Section>
    </div>
  );
}
