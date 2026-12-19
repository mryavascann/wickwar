# WickWar devnet program

The Rust engine and the Anchor program share the same state transitions. Use Node 24 and Rust stable for the offline checks. The Anchor workspace lives under `programs/` so the Windows engine tests can run independently of the Solana toolchain.

```powershell
cd wickwar/onchain
npm.cmd ci
cargo test
npm.cmd test
node scripts/e2e.mjs --kuru
```

The build uses WSL, Cargo, Python 3 and Solana SBF tools. From this directory run `wsl.exe bash scripts/wsl-build.sh`. The script stages only source files in a new build directory under `~/wickwar-onchain`, runs the Anchor tests, assembles the IDL from Anchor's idl-build output and exports both files to `target-out/`. Running with `--kuru` prints the offline plan. Repeat the Node dry run after building to check transaction encoding against the IDL.

Run `wsl.exe bash scripts/wsl-build.sh --mainnet` to build `target-out/wickwar-mainnet.so`.
Mainnet rooms accept only the official BONK and PENGU mints in either order so the staked tokens match the price feeds.

## Client contract

- Room seeds are `["room", A, sessionA]`. Generate a fresh session per room. The two stake values are exact SPL base units. The mint order is dBONK, dPENGU. Use distinct legacy SPL mints without a freeze authority.
- The two vaults and choices use `["vault" or "choice", room, seat]` with one-byte seats 0 and 1. Only the room and choices are delegated. The program sets up private access for each wallet and its session before opening selection.
- Room phases are 10 waiting, 11 joined, 12 delegated, 1 selecting, 4 locked and waiting for a fresh pair, 2 sampling and 3 finished. Round indices start at zero. Read only the first `count[i]` values in `game.samples[i]`. Opening prices are in units of 10^-12. Each candle starts at 0 ppm. An unrevealed line is 9.
- Each round locks once. A fresh pair at the selection deadline or up to three seconds later starts the candle. The opening tick is separate from the 40 samples.
- Board fields appended in this version require new rooms. The first `tick_count` bits of `fresh_bits` record accepted ticks from match start, least significant bit first. A set bit means both prices passed validation and freshness checks.
- `invalid_reason` is 0 for no error, 1 for missing opening prices, 2 for lock failure, 3 for a gap over six seconds, 4 for more than 25% stale samples, 5 for invalid ppm arithmetic, 6 for a round or sample limit and 7 for cancellation or timeout.
- Results are 0 pending, 1 A, 2 B, 3 draw and 4 invalid. Settlement requires the four player associated token accounts. The community PDA for each mint is `["community", mint]`. The fee rounds down in base units.
- The day is the Unix day at join. League weeks are consecutive seven-day periods from the Unix epoch. Pair markers sort the two wallet byte strings and use a signed little-endian 64-bit day. Each pair contributes at most one decisive result per day.
- `cancel_room` refunds an unmatched creator. `expire` invalidates a joined room after 120 seconds without delegation. `finish` retries a finished return or invalidates a stalled rollup after 180 seconds from join before start, or more than 15 seconds without ticks during play. Call `settle` after return.

## Devnet run

Use the deployed program matching the IDL. Keep the devnet payer outside the repository. The client checks the genesis hash and TEE identity before funding. It creates temporary wallets, mints and token accounts. Wallets pay the TEE fees and session keys sign the choices. The temporary keys are kept in memory only.

```powershell
cd wickwar/onchain
node scripts/e2e.mjs --payer "<path-to-keypair.json>" --program B77wKux3Uyjb97XkWth84NqRoateymRe859BQcvqyZMZ
```

The JSON and Markdown reports in `results/` contain transaction links, access checks, balances, the match result and any recovery attempts. The shared engine fixtures are in `../spec/golden-matches.json` with a build-time fallback in `spec/`.
