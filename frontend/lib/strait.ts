// Strait GraphQL client + view helpers (server-side).

// Strait runs one node per network; the dashboard can point at either. Each
// network has its own API endpoint and block-explorer bases (all overridable
// via env). Add a network here and a route segment picks it up automatically.
export type Network = "mainnet" | "testnet";

type NetworkConfig = {
  label: string;
  apiUrl: string;
  hemiExplorer: string;
  btcExplorer: string;
  ethExplorer: string;
};

export const NETWORKS: Record<Network, NetworkConfig> = {
  mainnet: {
    label: "Mainnet",
    apiUrl: process.env.STRAIT_API_URL ?? "http://localhost:8080/graphql",
    hemiExplorer: process.env.NEXT_PUBLIC_HEMI_EXPLORER ?? "https://explorer.hemi.xyz",
    btcExplorer: process.env.NEXT_PUBLIC_BTC_EXPLORER ?? "https://mempool.space",
    ethExplorer: process.env.NEXT_PUBLIC_ETH_EXPLORER ?? "https://etherscan.io",
  },
  testnet: {
    label: "Testnet",
    apiUrl: process.env.STRAIT_TESTNET_API_URL ?? "http://localhost:8081/graphql",
    hemiExplorer:
      process.env.NEXT_PUBLIC_HEMI_TESTNET_EXPLORER ?? "https://testnet.explorer.hemi.xyz",
    btcExplorer:
      process.env.NEXT_PUBLIC_BTC_TESTNET_EXPLORER ?? "https://mempool.space/testnet",
    ethExplorer:
      process.env.NEXT_PUBLIC_ETH_TESTNET_EXPLORER ?? "https://sepolia.etherscan.io",
  },
};

export const DEFAULT_NETWORK: Network = "mainnet";

/** Narrow an arbitrary route segment to a known Network. */
export function isNetwork(s: string | undefined): s is Network {
  return s === "mainnet" || s === "testnet";
}

export type Transfer = {
  id: string;
  asset: string;
  direction: string;
  route: string;
  amount: string;
  /** Decimals of `amount`; null only for an ERC-20 the indexer couldn't resolve. */
  assetDecimals: number | null;
  assetContract: string | null;
  /** For BTC_TO_HEMI this is always `btctx:<txid>`, never a real Bitcoin address —
   *  Bitcoin's UTXO model has no single unambiguous sender. Permanent, not a
   *  placeholder awaiting enrichment. See docs/api-integration.md §6. */
  sender: string;
  recipient: string;
  status: string;
  sourceChain: string;
  sourceTxHash: string;
  sourceBlock: number;
  sourceTimestamp: string;
  destChain: string | null;
  destTxHash: string | null;
  destBlock: number | null;
  sourceFee: string | null;
  destFee: string | null;
  /** HEMI_TO_ETH only: OP Stack withdrawal hash (key on the L1 OptimismPortal). */
  withdrawalHash: string | null;
  /** HEMI_TO_ETH only: when the withdrawal was proven on L1 (challenge window start). */
  provenAt: string | null;
  popAnchored: boolean;
  popKeystoneBlock: number | null;
  popScore: number | null;
  popAnchoredAt: string | null;
  /** Bitcoin tx of the PoP publication that anchors this transfer (the proof). */
  popBitcoinTxid: string | null;
  popBitcoinBlock: number | null;
  initiatedAt: string;
  finalizedAt: string | null;
};

export type Stats = {
  totalTransfers: number;
  initiated: number;
  anchored: number;
  proving: number;
  finalized: number;
  failed: number;
  reorged: number;
  popAnchored: number;
};

const TRANSFER_FIELDS = `
  id asset assetDecimals assetContract direction route amount sender recipient status
  sourceChain sourceTxHash sourceBlock sourceTimestamp
  destChain destTxHash destBlock
  sourceFee destFee withdrawalHash provenAt
  popAnchored popKeystoneBlock popScore popAnchoredAt popBitcoinTxid popBitcoinBlock
  initiatedAt finalizedAt
`;

/** How long the frontend server reuses an identical API response. */
const API_CACHE_SECONDS = 15;

/** Run a GraphQL query against the Strait node. Returns null on any failure so
 *  pages can render an "indexer offline" state instead of crashing. */
export async function graphql<T>(
  query: string,
  variables?: Record<string, unknown>,
  network: Network = DEFAULT_NETWORK,
): Promise<T | null> {
  try {
    const res = await fetch(NETWORKS[network].apiUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      // Share responses across viewers for a few seconds: every dashboard
      // refresh would otherwise hit the API once per open tab.
      next: { revalidate: API_CACHE_SECONDS },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json.errors) {
      console.error("GraphQL errors:", json.errors);
      return null;
    }
    return json.data as T;
  } catch (e) {
    console.error("Strait API unreachable:", e);
    return null;
  }
}

export const PAGE_SIZE = 20;

export async function getOverview(
  network: Network = DEFAULT_NETWORK,
  page: number = 1,
): Promise<{
  stats: Stats;
  transfers: Transfer[];
  hasNextPage: boolean;
} | null> {
  const offset = (page - 1) * PAGE_SIZE;
  const data = await graphql<{ stats: Stats; transfers: Transfer[] }>(
    `{
      stats { totalTransfers initiated anchored proving finalized failed reorged popAnchored }
      transfers(limit: ${PAGE_SIZE + 1}, offset: ${offset}) { ${TRANSFER_FIELDS} }
    }`,
    undefined,
    network,
  );
  if (!data) return null;
  const hasNextPage = data.transfers.length > PAGE_SIZE;
  return { stats: data.stats, transfers: data.transfers.slice(0, PAGE_SIZE), hasNextPage };
}

export async function getTransfer(
  id: string,
  network: Network = DEFAULT_NETWORK,
): Promise<Transfer | null> {
  const data = await graphql<{ transfer: Transfer | null }>(
    `query($id: UUID!) { transfer(id: $id) { ${TRANSFER_FIELDS} } }`,
    { id },
    network,
  );
  return data?.transfer ?? null;
}

/** Search transfers by id / address / tx hash, with optional status & route filters. */
export async function searchTransfers(
  network: Network,
  opts: { query?: string; status?: string; route?: string; page?: number },
): Promise<{ transfers: Transfer[]; hasNextPage: boolean }> {
  const page = opts.page ?? 1;
  const offset = (page - 1) * PAGE_SIZE;
  const data = await graphql<{ searchTransfers: Transfer[] }>(
    `query($q: String, $s: String, $r: String, $l: Int, $o: Int) {
       searchTransfers(query: $q, status: $s, route: $r, limit: $l, offset: $o) { ${TRANSFER_FIELDS} }
     }`,
    {
      q: opts.query || null,
      s: opts.status || null,
      r: opts.route || null,
      l: PAGE_SIZE + 1,
      o: offset,
    },
    network,
  );
  const rows = data?.searchTransfers ?? [];
  const hasNextPage = rows.length > PAGE_SIZE;
  return { transfers: rows.slice(0, PAGE_SIZE), hasNextPage };
}

// ── View helpers ─────────────────────────────────────────────────────────────

export const STATUSES = ["INITIATED", "PROVING", "ANCHORED", "FINALIZED", "FAILED", "REORGED"] as const;

export function statusStyle(status: string): { dot: string; text: string; label: string } {
  switch (status) {
    case "FINALIZED":
      return { dot: "bg-emerald-400", text: "text-emerald-300", label: "Finalized" };
    case "ANCHORED":
      return { dot: "bg-orange-400", text: "text-orange-300", label: "Anchored" };
    case "PROVING":
      return { dot: "bg-sky-400", text: "text-sky-300", label: "Proving" };
    case "INITIATED":
      return { dot: "bg-zinc-400", text: "text-zinc-300", label: "Initiated" };
    case "FAILED":
      return { dot: "bg-red-500", text: "text-red-400", label: "Failed" };
    case "REORGED":
      return { dot: "bg-fuchsia-400", text: "text-fuchsia-300", label: "Reorged" };
    default:
      return { dot: "bg-zinc-500", text: "text-zinc-400", label: status };
  }
}

/** Deposit (into Hemi) vs Withdrawal (out of Hemi), from the transfer direction.
 *  Badges are deliberately neutral: every hue is reserved for a status (see
 *  `statusStyle`), so the kind is told apart by its arrow and label, not color. */
export function transferKind(direction: string): { label: string; hint: string; cls: string } {
  const cls = "text-zinc-300 border-white/15";
  return direction === "OUT"
    ? { label: "↑ Withdrawal", hint: "out of Hemi", cls }
    : { label: "↓ Deposit", hint: "into Hemi", cls };
}

/** `route` is a path (`ETH_TO_HEMI` etc.), not a currency — the standard bridge
 *  tunnels native ETH *and* any ERC-20 (HEMI, WBTC, cbBTC, ...) over the same ETH
 *  routes. Never infer the display unit from `route`/`direction` — always use the
 *  transfer's own `asset`. BTC routes are the one exception: those only ever
 *  carry native BTC. See docs/api-integration.md §2. */
export function routeLabel(route: string): string {
  const map: Record<string, string> = {
    BTC_TO_HEMI: "BTC → Hemi",
    HEMI_TO_BTC: "Hemi → BTC",
    ETH_TO_HEMI: "ETH → Hemi",
    HEMI_TO_ETH: "Hemi → ETH",
  };
  return map[route] ?? route;
}

/** Decimals by symbol, read from the Hemi mainnet token contracts (Nov 2026).
 *  Only a fallback: the API returns `assetDecimals` resolved on-chain at ingest.
 *  Mirrors `known_decimals` in strait-core. */
const KNOWN_DECIMALS: Record<string, number> = {
  BTC: 8, hemiBTC: 8, cbBTC: 8, WBTC: 8,
  USDC: 6, "USDC.e": 6, USDT: 6, XAUt: 6,
  ETH: 18, WETH: 18, HEMI: 18, VUSD: 18, tBTC: 18, DAI: 18,
};

function decimalsFor(asset: string, decimals?: number | null): number {
  if (decimals != null) return decimals;
  return KNOWN_DECIMALS[asset] ?? 18;
}

/** Format an atomic-unit amount into a human value with its asset.
 *  Values ≥ 1 keep up to `digits` fractional digits; values < 1 keep `digits`
 *  significant digits, so a dust-sized amount never collapses to "0".
 *  Default 6 (detail page); tables pass `{ compact: true }` for 4. */
export function formatAmount(
  t: { asset: string; amount: string; assetDecimals?: number | null },
  opts: { compact?: boolean } = {},
): string {
  const digits = opts.compact ? 4 : 6;
  const { asset, amount } = t;
  const decimals = decimalsFor(asset, t.assetDecimals);
  let v: bigint;
  try {
    v = BigInt(amount);
  } catch {
    return `${amount} ${asset}`;
  }
  const neg = v < BigInt(0);
  if (neg) v = -v;
  const base = BigInt(10) ** BigInt(decimals);
  const whole = v / base;
  const frac = v % base;
  let fracStr = frac.toString().padStart(decimals, "0");
  if (whole === BigInt(0) && frac !== BigInt(0)) {
    const firstSig = fracStr.search(/[1-9]/);
    fracStr = fracStr.slice(0, firstSig + digits);
  } else {
    fracStr = fracStr.slice(0, digits);
  }
  fracStr = fracStr.replace(/0+$/, "");
  const wholeStr = whole.toLocaleString("en-US");
  return `${neg ? "-" : ""}${fracStr ? `${wholeStr}.${fracStr}` : wholeStr} ${asset}`;
}

export function shortHash(hash: string | null | undefined, lead = 8, tail = 6): string {
  if (!hash) return "—";
  if (hash.length <= lead + tail + 1) return hash;
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Whether the source leg is a real, observed transaction. BTC carries a real
 *  txid; an EVM source is only real once we've seen its block. ETH→Hemi currently
 *  mirrors the Hemi mint hash as a placeholder until the L1 deposit is matched,
 *  so a zero source block means "not yet observed" — don't link it. */
export function sourceObserved(t: Transfer): boolean {
  return t.sourceChain === "BITCOIN" || t.sourceBlock > 0;
}

/** Format a per-leg network fee for display: sats→BTC on Bitcoin, wei→ETH (or gwei
 *  when tiny) on EVM chains. Returns null when no fee was captured. */
export function formatFee(chain: string | null, fee: string | null): string | null {
  if (!fee || fee === "0") return null;
  if (chain === "BITCOIN") {
    return `${(Number(fee) / 1e8).toFixed(8)} BTC`;
  }
  const eth = Number(fee) / 1e18;
  return eth < 0.00001
    ? `${(Number(fee) / 1e9).toLocaleString()} gwei`
    : `${eth.toFixed(6)} ETH`;
}

/** Build an explorer link for a tx on a given chain ("BITCOIN" | "HEMI" | "ETHEREUM"). */
export function txExplorerUrl(
  chain: string | null,
  hash: string | null,
  network: Network = DEFAULT_NETWORK,
): string | null {
  if (!hash) return null;
  const cfg = NETWORKS[network];
  switch (chain) {
    case "BITCOIN":
      return `${cfg.btcExplorer}/tx/${hash.replace(/^0x/, "")}`;
    case "HEMI":
      return `${cfg.hemiExplorer}/tx/${hash}`;
    case "ETHEREUM":
      return `${cfg.ethExplorer}/tx/${hash}`;
    default:
      return null;
  }
}
