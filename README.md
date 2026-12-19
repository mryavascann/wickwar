# WickWar
Memecoin duels on a live chart.

Turn your memecoin rivalry into a duel for your friend's real coins: secretly pick where to strike on a live price chart.

## How a match works

1. You have 4 seconds to secretly pick one of seven lines (−3 to +3), and you can’t reuse a line.
2. You hit if the price touches your line during the 20-second candle, and if you both hit, the line farther from the opening price wins the round.
3. Whoever leads after three rounds keeps their coins and takes 97% of the opponent’s stake.
4. A tie triggers one extra round, then the greater total distance of successful hits wins, and a remaining tie refunds both players.

## Stakes

| Outcome | Where the coins go |
|---|---|
| Entry | Each player stakes about $1 in their own memecoin. |
| Winner | All of their own stake plus 97% of the loser’s stake. |
| Weekly community pool | The remaining 3% of the loser’s stake. |
| Draw or invalid match | Both players get a full refund. |

## Why MagicBlock

A Private Ephemeral Rollup runs inside a trusted execution environment (TEE) so neither your opponent nor the operator can read your pick. The rollup handles fast, fee-free moves while Solana’s base layer handles escrow and payouts.

A brief wick can decide a round. Reading prices every 2 seconds missed short spikes and agreed with the reference on only 169 of 186 calls. With Hydra reading prices every 0.5 seconds inside the TEE, [agreement reached 183 of 186 (98.39%)](experiments/timer-proof/results/).

## Status

- Timer + price feed proof on MagicBlock devnet TEE → [experiments/timer-proof](experiments/timer-proof/)
- Full match on devnet, end to end: both picks stay private inside the TEE (the opponent's read is denied), Hydra samples BONK/PENGU 40 times per candle, three rounds are scored on-chain, and settlement pays the winner 97% of the loser's stake with 3% to the community pool → [onchain/proof](onchain/proof/devnet-match-2026-12-19.md) (every transaction is linked to the explorer)
- Match program, shared Rust rules engine and golden matches → [onchain](onchain/)
- Free match against a bot in the browser, replaying recorded TEE prices → [app](app/)

## Built with

Solana, Anchor 1.0.2, MagicBlock Ephemeral Rollups SDK 0.18.0, Hydra 0.2.2 and Pyth Lazer price feeds via the MagicBlock oracle (BONK, PENGU).
