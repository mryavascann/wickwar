# WickWar on-chain program

The Rust engine and the Anchor program share the same state transitions. Use Node 24 and Rust stable for the offline checks. The Anchor workspace lives under `programs/` so the Windows engine tests can run independently of the Solana toolchain.

```powershell
cd wickwar/onchain
npm.cmd ci
cargo test
cargo test --manifest-path programs/Cargo.toml
cargo test --manifest-path programs/Cargo.toml --features mainnet
npm.cmd test
node scripts/e2e.mjs --kuru
```

The build uses WSL, Cargo, Python 3 and Solana SBF tools. From this directory run `wsl.exe bash scripts/wsl-build.sh`. The script stages only source files in a new build directory under `~/wickwar-onchain`, runs the Anchor tests, assembles the IDL from Anchor's idl-build output and exports both files to `target-out/`. Running with `--kuru` prints the offline plan. Repeat the Node dry run after building to check transaction encoding against the IDL.

Run `wsl.exe bash scripts/wsl-build.sh --mainnet` to build `target-out/wickwar-mainnet.so`.
The permanent coin order is BONK, PENGU, WIF, POPCAT, FARTCOIN, MEW. Mainnet accepts two different official mints. The scheduled tick reads the lower index first, independently of seat and mint byte order.

## Client contract

Each player pays 0.0015 SOL per live match in MagicBlock fees. Match account rent is returned.

- Room seeds are `["room", A, sessionA]`. Generate a fresh session per room. The two stake values are exact SPL base units in seat order. On devnet, call `init_test_mint(index)` for each missing test mint. It is safe to repeat. Use distinct legacy SPL mints without a freeze authority.
- `create_room` fixes the guest mint. With `create_quick`, sign six amounts in permanent coin order. Zero disables a guest option. Both host and default guest must be funded in the offer. During phase 10 the first three rows of `game.open` store these amounts as unsigned little-endian bit patterns. Joining selects the approved guest amount and clears those rows.
- Vaults use `["vault", room, seat]` with one-byte seats 0 and 1. Only the room is delegated.
- Generate a fresh random 32-byte seed for each `start_match`. Derive the crank under the Hydra ephemeral program with `["crank", room, seed]`. The room stores the address in `room.crank`.
- Pick accounts use `["choice", room, crank, seat]`. At start the program creates them on the TEE and grants each wallet and its session private access to its own pick. It closes the picks and their permissions before returning the room.
- Room phases are 10 waiting, 11 joined, 12 delegated, 1 selecting, 4 locked and waiting for a fresh pair, 2 sampling and 3 finished. Round indices start at zero. Read only the first `count[i]` values in `game.samples[i]`. Opening prices are in units of 10^-12. Each candle starts at 0 ppm. An unrevealed line is 9.
- Each round locks once. A fresh pair at the selection deadline or up to three seconds later starts the candle. The opening tick is separate from the 40 samples.
- Board fields appended in this version require new rooms. The first `tick_count` bits of `fresh_bits` record accepted ticks from match start, least significant bit first. A set bit means both prices passed validation and freshness checks.
- `invalid_reason` is 0 for no error, 1 for missing opening prices, 2 for lock failure, 3 for a gap over six seconds, 4 for more than 25% stale samples, 5 for invalid ppm arithmetic, 6 for a round or sample limit and 7 for cancellation or timeout.
- Results are 0 pending, 1 A, 2 B, 3 draw and 4 invalid. Wait for the room to return to program ownership on L1. Supply both writable player wallets and all four player associated token accounts (ATAs) at settlement.
- `cancel_room` refunds an unmatched creator. `expire` invalidates a joined room after 120 seconds without delegation. `finish` retries a finished return or closes a room that has not started 120 seconds after join (a lone Ready wins, otherwise both stakes return), or invalidates a match after more than 15 seconds without ticks during play. Call `settle` after return.

## Settlement and league

The winner keeps their stake and receives the loser's stake less a 3% fee rounded down in base units. Every decisive settlement sends that fee to the losing mint's pool. Draws and invalid matches refund both stakes. After transfers, the program closes each vault to its player and the room to A. `cancel_room` closes A's vault and room to A. Index the Anchor event `MatchSettled { room, a, b, mint_a, mint_b, result, score, stake, fees, week }` for match history.

Use the join timestamp for both `day = floor(timestamp / day_length)` and `week = floor(timestamp / period)`. The day length is 86,400 seconds on mainnet and equals the 900-second period on devnet. Encode both indices as signed little-endian i64 values. Sort raw public key bytes independently for the wallets and mints. Index 0 is the smaller mint and index 1 the larger, regardless of seat.

| Account | PDA seeds | Contents |
|---|---|---|
| Pair | `["pair", wallet_lo, wallet_hi, day]` | One counted flag per wallet pair per UTC day |
| League | `["league", week, mint_lo, mint_hi]` | `wins: [u64; 2]`, `pot: [u64; 2]`, `snapshot: bool` |
| Pool | `["pool", week, mint_lo, mint_hi, mint]` | Self-authorized SPL token account. BONK/PENGU and disposable E2E pairs retain `["pool", week, mint]`. |
| Player | `["player", week, mint_lo, mint_hi, wallet]` | `wins: [u32; 2]` for both coins |

Only the first decisive settlement for a pair that day counts. It adds one win to the winning mint in the league and the winner's record. The settlement payer funds newly created accounts. The live client gives the winner's session the first opportunity to settle and delays the loser's fallback. On devnet, use disjoint mint pairs for disposable E2E tests. Those pairs retain legacy per-mint pools and must use two unregistered test mints.

## Claiming both tokens

| Build | Period from Unix epoch | Delay after period end |
|---|---:|---:|
| Default (devnet) | 900 seconds | 60 seconds |
| `mainnet` | 604800 seconds | 3600 seconds |

The wallet signs `claim(week)` once when `now >= (week + 1) * period + delay`. A league with no wins cannot pay claims. The first successful claim freezes the standings and records both pool balances in `pot`. Later fees and rounding remainders stay in the pools.

The mint with more wins leads. Both lead in a tie. For each mint `m`, the program uses u128 arithmetic to pay `floor(pot[m] * player_wins_for_leaders / total_wins_for_leaders)`. For a 3–3 tie, a player with one win on each side receives 2/6 of each balance. Pots of 100 and 50 base units pay 33 and 16.

The player funds missing ATAs. The same transaction closes the player's record and sends its rent to the player, including when their share is zero. A closed record cannot claim again.

## Devnet run

Use the deployed program matching the IDL. Keep the devnet payer outside the repository. The client checks the genesis hash and TEE identity before funding. It creates temporary wallets, mints and token accounts. Wallets pay the TEE fees and session keys sign the choices. The temporary keys are kept in memory only.

```powershell
cd wickwar/onchain
node scripts/e2e.mjs --payer "<path-to-keypair.json>" --program B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ
```

Append `--claim` to wait until the join period ends plus 60 seconds (up to 16 minutes), submit the winner's claim after a decisive match and check token balances. Keep the process running while it holds the temporary wallets.

The JSON and Markdown reports in `results/` contain transaction links, access checks, balances, the match result and any recovery attempts. The shared engine fixtures are in `../spec/golden-matches.json` with a build-time fallback in `spec/`.
