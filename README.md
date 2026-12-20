# WickWar
Memecoin duels on a live chart.

Turn your memecoin rivalry into a duel for your friend's real coins: secretly pick where to strike on a live price chart.

![PENGU lands a +2 hit on BONK while the candle chart plays in the corner](docs/fight.jpg)

[Free demo at wickwar.xyz](https://wickwar.xyz/) · [Live duel on Devnet](https://wickwar.xyz/?live) · [Weekly pool](https://wickwar.xyz/?live&pool)

Devnet program [`B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ`](https://explorer.solana.com/address/B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ?cluster=devnet)

## How to try
1. Use two browser profiles with separate Phantom wallets. In each, enable Testnet Mode and select Solana Devnet.
2. Get Devnet SOL for both wallets from the [Solana faucet](https://faucet.solana.com).
3. Open the live duel in both profiles and press Quick match in each, picking different fighters. When the private room opens, both press Ready.
4. Both wallets receive test tokens automatically on entry.

## How a match works

1. Once your rival joins, both of you press Ready within 2 minutes. If only one player does, that player wins as if they had won the match, and if neither does, both stakes return.
2. You have 8 seconds to secretly pick one of seven lines (−3 to +3), and you can’t reuse a line. The next pick opens after the hit replay.
3. You hit if the price touches your line during the 20-second candle, and if you both hit, the line farther from the opening price wins the round.
4. Whoever leads after three rounds keeps their coins and takes 97% of the opponent’s stake.
5. A tie triggers one extra round, then the greater total distance of successful hits wins, and a remaining tie refunds both players.

## Stakes

Each player pays 0.0015 SOL per live match in MagicBlock fees. Match account rent is returned.

| Outcome | Where the coins go |
|---|---|
| Entry | Each player stakes $1 or $5 in their own memecoin. |
| Winner | All of their own stake plus 97% of the loser’s stake. |
| Weekly pool | 3% of the loser’s stake, rounded down in the loser’s token. |
| Draw or invalid match | Both players get a full refund. |

## Weekly pool

Each decisive match adds its fee to the pool for the period when the second player joined. Matches between the same two wallets that started on the same UTC day earn at most one win for the league. The first decisive result to settle earns that win for the winner’s coin. Swapping seats or switching coins does not reset the limit. Rematches still pay out and contribute fees.

The coin with the most counted wins leads the league. If both coins tie, both lead. Your share of **each token** is your counted wins for the leaders divided by all counted wins for the leaders. For example, if BONK leads with 10 wins and you earned 2 of them, you receive 20% of both token balances, rounded down to whole base units.

Mainnet periods last seven days from the Unix epoch. Claims open one hour after each period ends. Devnet uses 15-minute periods and a one-minute wait. The first claim fixes both balances and the standings. Later fees stay in the pool.

Open **Pool** in a live duel to see both coin totals, both token balances and your counted wins. **Claim** signs one transaction per eligible period from the last four completed periods. It pays both tokens and closes your win record, returning its SOL rent even if your share is zero. The program also accepts older claims.

Settlement returns each player's vault rent and the creator's room rent. Picks never touch Solana's base layer: they live only inside the TEE and are closed there when the match ends. Cancelling before anyone joins returns the stake and both account balances to the creator.

## Why MagicBlock

A Private Ephemeral Rollup runs inside a trusted execution environment (TEE) so neither your opponent nor the operator can read your pick. The rollup handles fast, fee-free moves while Solana’s base layer handles escrow and payouts.

A brief wick can decide a round. Reading prices every 2 seconds missed short spikes and agreed with the reference on only 169 of 186 calls. With Hydra reading prices every 0.5 seconds inside the TEE, [agreement reached 183 of 186 (98.39%)](experiments/timer-proof/results/).

## Status

- Timer + price feed proof on MagicBlock devnet TEE → [experiments/timer-proof](experiments/timer-proof/)
- [Recorded devnet match](onchain/proof/devnet-match-2026-12-20.md) on the current program: picks stay hidden from the rival and never reach Solana's base layer (`choicesAbsentOnL1: true`), 40 price samples per candle, three rounds scored on-chain and a 97/3 settlement. The [earlier match](onchain/proof/devnet-match-2026-12-19.md) ran on the first version, which also delegated both pick accounts.
- Match program, shared Rust rules engine and golden matches → [onchain](onchain/)
- Free match against a bot in the browser, replaying recorded TEE prices → [app](app/)

## Built with

Solana, Anchor 1.0.2, MagicBlock Ephemeral Rollups SDK 0.18.0, Hydra 0.2.2 and Pyth Lazer price feeds via the MagicBlock oracle (BONK, PENGU).
