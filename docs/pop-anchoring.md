# PoP Anchoring & Bitcoin Finality

Hemi anchors its blocks to Bitcoin through Proof-of-Proof (PoP). This is what gives Hemi "Bitcoin-grade" finality. This guide explains how it works, how Strait reports it, and how to verify a Hemi block is Bitcoin-final yourself.

> **How Strait does it:** Strait reads PoP publications directly from Bitcoin. The publication format, finality rule, scanner and configuration are documented in [pop-bitcoin-finality.md](pop-bitcoin-finality.md). This page is the integrator's overview, plus the `PoPPayoutsV2` reward contract.

---

## How PoP anchoring works

1. Every **25th Hemi block** is a **keystone**.
2. PoP miners publish keystones to Bitcoin, one `OP_RETURN` output per keystone: `"HEMI"` + a 76-byte abbreviated keystone (the keystone block number, the first 12 bytes of its hash, its parent hash prefix, its state root, and a link to the previous keystone).
3. A published keystone commits to the keystone chain before it, so it anchors **every Hemi block at or below it**.
4. Once that Bitcoin transaction is buried under enough Bitcoin blocks, reversing the Hemi block would mean reorganizing Bitcoin.

Miners publish in **batches**: many Bitcoin blocks contain no publication, then one contains several keystones. Not every keystone is published, and that's fine: a later keystone covers the earlier blocks.

```
Hemi blocks:   … 5,757,610 … 5,757,625 … 5,757,650 … 5,757,700 …
                     │           (keystone)  (keystone)  (keystone)
                     │                │
                     └── anchored by ─┘  the earliest published keystone ≥ 5,757,610
                                         (here 5,757,625, in Bitcoin block 976,349)
```

### The finality rule

> Hemi block **N** is anchored by the **earliest Bitcoin publication of any valid keystone ≥ N**. Its Bitcoin confirmations are N's Bitcoin finality.

| Threshold | Confirmations | Meaning |
|---|---|---|
| Bitcoin-final | 6 | Strait sets `popAnchored = true` |
| Super-final | 10 | Hemi's own superfinality threshold |

How long this takes depends on when miners publish their next batch, plus about an hour for 6 Bitcoin confirmations.

---

## Using it from Strait

### On transfers

Every route gets Bitcoin finality. A transfer's Hemi block is its **source block** for withdrawals (`HEMI_TO_BTC`, `HEMI_TO_ETH`) and its **mint block** (`destBlock`) for deposits (`BTC_TO_HEMI`, `ETH_TO_HEMI`).

| Field | Meaning |
|---|---|
| `popAnchored` | The transfer's Hemi block is Bitcoin-final (6+ confirmations) |
| `popKeystoneBlock` | The published keystone that anchors it (≥ the transfer's Hemi block) |
| `popBitcoinTxid` / `popBitcoinBlock` | The Bitcoin transaction (and block) carrying that publication: the proof |
| `popAnchoredAt` | Bitcoin block time of the publication |
| `popScore` | Only set if `PoPPayoutsV2` payouts anchored it (see below); `null` otherwise |

`popAnchored` is separate from `status`. A deposit is `FINALIZED` as soon as the funds are minted on Hemi; `popAnchored` becomes `true` later, while `status` stays `FINALIZED`. Subscribe to the `transfer.pop_anchored` webhook to be told when it happens.

```javascript
// Funds available
if (transfer.status === "FINALIZED") showFundsAvailable(transfer);

// Bitcoin-grade finality, for high-value settlement (collateral, treasury, compliance)
if (transfer.status === "FINALIZED" && transfer.popAnchored) {
  releaseLoanCollateral(transfer);
  // proof: https://mempool.space/tx/${transfer.popBitcoinTxid}
}
```

For most consumer use (wallets, bridge UIs), `FINALIZED` is enough. Check `popAnchored` as well when you need Bitcoin-grade finality.

### For any Hemi block

```graphql
{ popFinality(hemiBlock: 5757610) {
    status keystoneBlock bitcoinTxid bitcoinBlock confirmations bitcoinFinal superFinal
} }
```

```bash
curl https://api.straitprotocol.com/pop/finality/5757610
```

`status` is `ANCHORED`, `PENDING` (no publication covers it yet) or `NOT_COVERED` (before the range Strait has read). See [pop-bitcoin-finality.md](pop-bitcoin-finality.md#api).

---

## Verifying it yourself

You don't have to trust Strait: every answer names a Bitcoin transaction you can check.

1. Open `bitcoinTxid` / `popBitcoinTxid` on any Bitcoin explorer and find the `OP_RETURN` output starting `6a4c5048454d49` (`OP_RETURN`, push 80 bytes, `"HEMI"`).
2. Decode the 76 bytes after `HEMI`: byte `0` version, `1..5` Ethereum block, `5..9` **Hemi keystone block** (big-endian), `9..20` parent hash prefix, `20..32` previous keystone hash prefix, `32..64` state root, `64..76` **block hash prefix**.
3. Fetch that Hemi block (`eth_getBlockByNumber`) and check its hash starts with the `64..76` bytes and its state root equals `32..64`.
4. Check the keystone block is ≥ your block, and count the Bitcoin transaction's confirmations.

Strait runs exactly these checks before trusting a publication; forged or non-canonical ones are stored as invalid and never anchor anything.

---

## The `PoPPayoutsV2` reward contract

`PoPPayoutsV2` pays PoP miners for publications. It is **not needed for finality**: miners publish to Bitcoin whether or not payouts run.

| Network | Address | Notes |
|---|---|---|
| Hemi Sepolia | `0x4a3b61C586DB4CD219E85aC0697b66916c7457AB` | Testnet |
| Hemi Mainnet (canonical) | `0x9a23ab7cb11cfb96e577da52a6ad5211ff24434b` | Watched by Strait (`HEMI_POP_PAYOUTS_CONTRACT`) |
| Hemi Mainnet (first deployment) | `0x9417dd2eba413cfc11e8d8e368c007bfa1385a40` | Earlier deployment, same owner |

> Source: [`hemilabs/pop-payouts`](https://github.com/hemilabs/pop-payouts)

### Mainnet deployment status (as of November 2026)

Both mainnet contracts were deployed by the Hemi team (owner `0xE067Dd6965bd87C81AbE658ed42FC02eB41d5Bd3`):

- **First deployment**: `0x9417dd2eba413cfc11e8d8e368c007bfa1385a40`, block 3,497,671, factory `0xf9705145175800f6f2e4a81261a4cb5406da6023`
- **Canonical deployment**: `0x9a23ab7cb11cfb96e577da52a6ad5211ff24434b`, block 3,497,724, factory `0x92f03ea43ee029dbd28b63029d6f07e1efdb7a1a`

**`mintPoPRewards()` has never been called on either contract**: `lastBlockRewarded = 0` on both, last checked November 18, 2026. Payouts are not active on mainnet, which is why Strait reads finality from Bitcoin instead.

### The event

```solidity
event PayoutRoundExecuted(
    uint64  indexed blockRewarded,   // a keystone (multiple of 25)
    uint256 rewardPool,              // HEMI paid to miners (atomic units)
    uint256 popScore                 // aggregate PoP quality score
);
```

Strait still watches this event. If payouts start, a payout round for keystone `K` also marks `BTC_TO_HEMI` deposits minted in `(K-25, K]` as `popAnchored` and fills `popScore`; a `popScore` of `0` only affects miner rewards. The event doesn't carry the Bitcoin transaction, so transfers anchored this way have no `popBitcoinTxid` unless a Bitcoin publication anchored them first.

```bash
cast call 0x9a23ab7cb11cfb96e577da52a6ad5211ff24434b \
  "lastBlockRewarded()(uint64)" \
  --rpc-url https://rpc.hemi.network/rpc
```

**Open questions for the Hemi team:**
- When will payout activation happen, and which deployment is canonical?
- Who calls `mintPoPRewards()`: the sequencer, a multisig, or an automated keeper?
