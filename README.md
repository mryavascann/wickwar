# WickWar: a fighting game where the price chart throws the punches

**WickWar turns memecoin rivalry into a 1v1 duel for real coins.**

You and your rival each stake $1 or $5 in the memecoin you fight as: BONK, PENGU, WIF, POPCAT, FARTCOIN or MEW. The fight runs on one live chart, the price of the two coins against each other: up means your coin is pulling ahead, down means your rival's is. Before each 20-second candle opens, you both secretly pick one of seven lines above or below its opening price. If the candle's wick touches your line, your hit lands, so you win by calling the move, not by your coin going up; if you both hit, the line farther from the opening price wins the round. Near lines hit more often, far lines win the clash, and each line works once per match. After three rounds the winner keeps their stake and takes 97% of the rival's; the other 3% goes to that pairing's weekly pot, paid to the players of whichever of the two coins wins more duels that week.

Picks live in a MagicBlock Private Ephemeral Rollup inside a TEE (a sealed hardware enclave), so your rival can't read them. MagicBlock's Hydra crank, an on-chain timer, reads both prices from the MagicBlock oracle every 0.5 seconds, 40 times per candle, so even a short wick counts. A session key signs your picks, so there are no wallet pop-ups mid-fight.

![Network: Solana mainnet](https://img.shields.io/badge/network-Solana%20mainnet-9945FF) ![MagicBlock Private Ephemeral Rollup in a TEE](https://img.shields.io/badge/MagicBlock-Private%20Ephemeral%20Rollup%20%28TEE%29-2b7bb9) ![Hydra crank: 0.5 s ticks](https://img.shields.io/badge/Hydra%20crank-0.5%20s%20ticks-2f9e6e) ![Prices: MagicBlock oracle](https://img.shields.io/badge/prices-MagicBlock%20oracle-5b4bd6) ![License: MIT](https://img.shields.io/badge/license-MIT-555555)

**[▶ Full demo, 2 min](https://youtu.be/gVLjk7hr1qM)** · **[Play free against a bot, no wallet](https://wickwar.xyz/)** · **[Live duel on mainnet](https://wickwar.xyz/?live)** · **[Judges: check it in two minutes](#judges-check-it-in-two-minutes)**

**Built for Solana Blitz v11 · Play the Market (MagicBlock).** Live on Solana mainnet with real coins, and on devnet with test tokens.

**Try it**

1. **Free trial, two minutes, no wallet.** Open [wickwar.xyz](https://wickwar.xyz/) and pick Free trial. You fight a bot on prices recorded from MagicBlock's TEE oracle.
2. **Live duel on mainnet.** Open [wickwar.xyz/?live](https://wickwar.xyz/?live), connect Phantom, pick your fighter and stake, and press Quick match: it joins a rival waiting with the same stake, or opens your room. If your wallet doesn't hold your coin yet, one wallet request swaps SOL for the stake through Jupiter and enters the match; the app shows the SOL needed before you sign. If nobody is waiting, your room stays open until a rival joins, and Cancel room returns your stake. When your rival joins, both press Ready. Best on a desktop browser.
3. **Devnet duel.** The same at [wickwar.xyz/?live&net=devnet](https://wickwar.xyz/?live&net=devnet) with Phantom's Testnet Mode and SOL from the [Solana faucet](https://faucet.solana.com). Test tokens arrive on entry. To fight yourself, use two browser profiles with two wallets.

![One free-trial round: BONK picks +3, the bot's pick stays hidden, the 20-second candle runs, and POPCAT takes the round](docs/gameplay.gif)

*One round of the free trial, 10 seconds: you pick +3, the bot's pick stays a ?, the candle runs on the BONK / POPCAT chart, and POPCAT takes the round.*

[![WickWar demo video, 2 minutes](docs/demo-thumbnail.jpg)](https://youtu.be/gVLjk7hr1qM)

| | |
|---|---|
| Program, mainnet and devnet | [`B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ`](https://explorer.solana.com/address/B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ) · [devnet](https://explorer.solana.com/address/B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ?cluster=devnet) |
| Mainnet match | [FARTCOIN vs WIF, settled on Solana](https://explorer.solana.com/tx/3K4ZHiMRArhNHQUJ87Ac5HnAmASVgCzNnpEX1NzpP5JkKUhhyaHZ4yDtR46MAkMXzzZpZ9k9SWc1E4GCwsNzApHw) |
| Privacy proof | [Recorded devnet match](onchain/proof/devnet-match-2026-12-20.md): the rival's read of a pick returns `hidden` |
| Price timer proof | [183 of 186 wick calls right at 0.5 s ticks](experiments/timer-proof/), in a separate 10-minute devnet experiment on BONK / PENGU |
| MagicBlock fee | 0.0015 SOL per player per match; match account rent is returned |
| Tests | 498 app tests (Vitest) and 62 Rust tests for the rules engine and the program pass on `main` ([how to run](#run-locally)) |
| Team | Buğra Yavaşcan · GitHub [@mryavascann](https://github.com/mryavascann) · X [@wickwarxyz](https://x.com/wickwarxyz) |

## Judges: check it in two minutes

| # | Do this | What you'll see |
|---|---|---|
| 1 | [Play one free match](https://wickwar.xyz/) | The whole loop on recorded oracle prices: a hidden pick, the candle, the hit replay and the round result |
| 2 | [Open a mainnet settlement](https://explorer.solana.com/tx/3K4ZHiMRArhNHQUJ87Ac5HnAmASVgCzNnpEX1NzpP5JkKUhhyaHZ4yDtR46MAkMXzzZpZ9k9SWc1E4GCwsNzApHw) | Program `B77w…ZMZ` runs `Settle` on Solana mainnet and pays the winner in real coins |
| 3 | [Open the recorded devnet match](onchain/proof/devnet-match-2026-12-20.md) | `"bReadsChoiceA": "hidden"`, `"publicReadsChoiceA": "hidden"` and `"choicesAbsentOnL1": true`, with every transaction linked |
| 4 | [Open the timer proof](experiments/timer-proof/) | Hydra ticks every 0.5 s agreed with a 250 ms reference on 183 of 186 wick calls; ticks every 2 s agreed on 169 |

| Blitz criterion | Where to see it |
|---|---|
| Creativity | The chart is the fighter: every line is a drawn move for that coin ([move list](art/MOVES.md)), and the wick decides the hit |
| Technical depth | Hidden picks in the TEE, a 0.5 s Hydra crank, oracle freshness checks and on-chain escrow, with one Rust rules engine checked against shared golden matches ([spec](spec/)) |
| What MagicBlock and Solana make possible | Simultaneous hidden picks and sub-second price sampling inside the rollup, settled with real coins on Solana |
| Links work | Every link above: free trial, mainnet duel, explorer transactions and proof files |
| Demo | [2-minute video](https://youtu.be/gVLjk7hr1qM) with English captions |

## How a match works

![The pick screen: seven lines from +3 to -3, the BONK / POPCAT chart, the live candle on the right and the bot's hidden pick](docs/pick-and-candle.jpg)

*The pick screen. Up is BONK ahead, down is POPCAT ahead. You picked +3 (green); the bot's pick stays a ? until the candle closes. The live candle on the right grows as the price moves, and the hit chances are on the right edge.*

1. Once your rival joins, both of you press Ready within 2 minutes. If only one player does, that player wins as if they had won the match, and if neither does, both stakes return.
2. You have 8 seconds (10 in the free trial) to secretly pick one of seven lines (−3 to +3), and you can't reuse a line. The next pick opens after the hit replay.
3. You hit if the price touches your line during the 20-second candle. If you both hit, the line farther from the opening price wins the round.
4. Whoever leads after three rounds keeps their coins and takes 97% of the rival's stake.
5. A tie triggers one extra round, then the greater total distance of successful hits wins, and a remaining tie refunds both players.

## What's at stake

| Outcome | Where the coins go |
|---|---|
| Entry | Each player stakes $1 or $5 in their own memecoin, priced by the MagicBlock oracle. |
| Winner | Keeps their whole stake and takes 97% of the loser's stake. |
| Loser | Their stake goes 97% to the winner and 3% to the weekly pool. |
| Weekly pool | 3% of each loser's stake, rounded down in the loser's token. |
| Draw or invalid match | Both players get a full refund. |

Each player pays 0.0015 SOL per live match in MagicBlock fees. Settlement returns each player's vault rent and the creator's room rent.

## Why MagicBlock, and where the code uses it

| MagicBlock piece | What it does in WickWar | Without it | Code | Proof |
|---|---|---|---|---|
| Private Ephemeral Rollup (TEE) | Each pick is an ephemeral account inside the TEE; only that player and their session key may read it, and it closes when the match ends | A pick on Solana's base layer is public, so the second player could read it and counter | [`per.rs`](onchain/programs/wickwar/src/per.rs) | [devnet match](onchain/proof/devnet-match-2026-12-20.md) |
| Ephemeral Rollup delegation | Only the room is delegated for the match; it commits back to Solana when the match ends, and `settle` then pays out on the base layer | Every pick and price tick would be a paid base-layer transaction | [`per.rs`](onchain/programs/wickwar/src/per.rs), [`lib.rs`](onchain/programs/wickwar/src/lib.rs) | `delegate_match` in the [devnet match](onchain/proof/devnet-match-2026-12-20.md) |
| Hydra crank | Calls `tick` every 50 slots (0.5 s) inside the rollup, 40 price samples per 20-second candle | Polling every 2 s missed short spikes: 169 of 186 instead of 183 | [`lib.rs`](onchain/programs/wickwar/src/lib.rs), [`engine`](onchain/engine/src/lib.rs) | [timer proof](experiments/timer-proof/) |
| MagicBlock oracle (Pyth Lazer feeds) | Reads both coins' prices inside the TEE and rejects prices older than 3 seconds or not fully verified | No trusted price inside the private rollup | [`oracle.rs`](onchain/programs/wickwar/src/oracle.rs) | [timer proof](experiments/timer-proof/) |
| Session key (WickWar's own, one per room) | You sign once to enter; a per-room session key signs your picks inside the rollup, with no pop-ups or fees during the fight | A wallet pop-up for every pick inside an 8-second window | [`session.ts`](app/src/live/session.ts) | [devnet match](onchain/proof/devnet-match-2026-12-20.md) |
| Solana base layer | Escrow, payouts and the weekly pool, in real SPL tokens | | [`funds.rs`](onchain/programs/wickwar/src/funds.rs) | [mainnet settlements](#on-chain-proof) |

### One match, step by step

```mermaid
sequenceDiagram
    autonumber
    participant P as Both players
    participant L1 as Solana mainnet
    participant PER as MagicBlock Private ER (TEE)
    participant H as Hydra crank + MagicBlock oracle
    P->>L1: create_room / join_room: both stakes go into escrow
    P->>L1: delegate_match: the room moves into the private rollup
    P->>PER: get_ready, then start_match schedules the crank
    loop Three rounds (plus overtime on a tie)
        P->>PER: choose: each pick is a private account, signed by the session key
        H->>PER: tick every 0.5 s with both coins' prices
        PER->>PER: the wick touches a line and the hit lands
    end
    PER->>L1: the room commits and undelegates when the match ends
    P->>L1: settle: the winner gets their stake and 97% of the rival's, 3% goes to the pairing's weekly pot
```

## Weekly pool

3% of every loser's stake goes to a weekly pot for that coin pairing, so BONK vs PENGU and BONK vs WIF each have their own. Each week, a pot pays the players of the coin with more counted wins in that pairing, split by their counted wins. Open **Pool** in a live duel ([wickwar.xyz/?live&pool](https://wickwar.xyz/?live&pool)) to see both coin totals and your wins, then **Claim** when the week ends.

<details>
<summary>Full pool rules</summary>

Each decisive match adds its fee to the pool for the period when the second player joined. Matches between the same two wallets that started on the same UTC day earn at most one win for the league. The first decisive result to settle earns that win for the winner's coin. Swapping seats or switching coins does not reset the limit. Rematches still pay out and contribute fees.

In each pairing, the coin with more counted wins leads. If both coins tie, both lead. Your share of **each token** is your counted wins for the leaders divided by all counted wins for the leaders. For example, if BONK leads with 10 wins and you earned 2 of them, you receive 20% of both token balances, rounded down to whole base units.

Mainnet periods last seven days from the Unix epoch. Claims open one hour after each period ends. Devnet uses 15-minute periods and a one-minute wait. The first claim fixes both balances and the standings. Later fees stay in the pool.

**Claim** signs one transaction per eligible period from the last four completed periods. It pays both tokens and closes your win record, returning its SOL rent even if your share is zero. The program also accepts older claims.

</details>

## On-chain proof

Solana mainnet, program `B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ`, settlements with real coins:

- FARTCOIN vs WIF: [`3K4ZHiMR…GsNzApHw`](https://explorer.solana.com/tx/3K4ZHiMRArhNHQUJ87Ac5HnAmASVgCzNnpEX1NzpP5JkKUhhyaHZ4yDtR46MAkMXzzZpZ9k9SWc1E4GCwsNzApHw)
- BONK vs PENGU: [`3ba5wkfC…MjhjnvLb`](https://explorer.solana.com/tx/3ba5wkfCJGxFjqPBqRjy9oSBnKqDsnVfJbertqdgicEo35HfJxxo7wgkJc154suka3CoaWV9qc7GTpCsMjhjnvLb)
- MEW vs POPCAT: [`44sr5dKi…9Lr53x6Ux`](https://explorer.solana.com/tx/44sr5dKi6tYojJtfdEBfDSW5m9LkEMCC9NbfKwHDTpLREFpkGdjebM8x9nHZKGfniqhRWKhJ8CDVJ9C9Lr53x6Ux)

MagicBlock devnet:

- [Recorded match](onchain/proof/devnet-match-2026-12-20.md): picks stay hidden from the rival and from a public read, never reach Solana's base layer, 40 price samples per candle, three rounds scored on-chain and a 97/3 settlement. Every L1 and TEE transaction is linked.
- [Earlier match](onchain/proof/devnet-match-2026-12-19.md) on the first version, which also delegated both pick accounts.
- [Timer and price feed experiment](experiments/timer-proof/): ten-minute runs at 50-slot and 200-slot ticks against a 250 ms reference.

## Six fighters, seven moves each

![PENGU lands a +2 hit on BONK while the candle chart plays in the corner](docs/fight.jpg)

*Round 3: both picks hit, and PENGU's +2 is farther from the opening price than BONK's +1, so PENGU takes the round.*

Every coin plays the same seven lines with the same rules, so no coin is stronger. Each line is drawn as a move that belongs to its coin: up lines are aerial or rising attacks because the price spikes up, down lines come from the ground because the price dips, and the farther the line, the bigger the move. See the [move list](art/MOVES.md).

## Repository map

| Path | What's inside |
|---|---|
| [`app/`](app/) | The browser game: free trial, live duel on mainnet and devnet, weekly pool |
| [`onchain/`](onchain/) | The Anchor program, the shared Rust rules engine and the match scripts |
| [`onchain/proof/`](onchain/proof/) | Recorded devnet matches with every transaction linked |
| [`experiments/timer-proof/`](experiments/timer-proof/) | The Hydra timer and price feed measurement |
| [`spec/`](spec/) | Golden matches, line definitions and recorded TEE prices |
| [`art/`](art/) | The move list for the six fighters |

## Run locally

```bash
cd app
npm ci
npm test
npm run dev
```

The free trial needs nothing else. The live duel on mainnet also needs `VITE_MAINNET_RPC=<your mainnet RPC URL>` in `app/.env.local`, because the hosted site reads mainnet through its own `/api/rpc` proxy. The on-chain build and tests are described in [`onchain/README.md`](onchain/README.md).

## Built with

Solana, Anchor 1.0.2, MagicBlock Ephemeral Rollups SDK, Hydra 0.2.2, Pyth Lazer price feeds through the MagicBlock oracle, and Jupiter for the entry swap.

## License

[MIT](LICENSE)

Pick your coin, and come beat me.
