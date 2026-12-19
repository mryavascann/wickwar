# Timer and price feed proof

Can a timer inside MagicBlock’s devnet TEE catch a brief wick? At 50 slots per tick, the program agreed with a 250 ms reference on **183 of 186** line touches or misses. [See the records and transactions](results/).

| Ten-minute run | Ticks | Median / longest gap | Touch agreement | Result |
|---|---:|---:|---:|---|
| 200 slots | 299 | 2 s / 2 s | 90.86% | Fail |
| 50 slots | 1,197 | 0.5 s / 0.5 s | 98.39% | Pass |

The Solana program delegates its state account to the devnet TEE. Hydra calls `tick` every 50 slots for up to 1,320 iterations. Each tick reads BONK and PENGU from the MagicBlock oracle, checks that both prices are 0–3 seconds old and tracks the high and low of the BONK/PENGU ratio in each 20-second candle. A 64-entry ring buffer holds recent ticks.

The crate keeps its original name, `fitil-deneme` (fitil = Turkish for wick). Console messages are in Turkish.

## Run the measurement

Start in `experiments/timer-proof/` with Node.js 24.2+ and npm. Replace the quoted placeholders with paths outside the repository. Use a devnet keypair funded with at least 0.05 devnet SOL for the measurement.

```sh
(cd client && npm ci && npm test)
(cd uploader && node --test --test-isolation=none yaz.test.mjs)

node client/olc.mjs --anahtar "<path-to-devnet-keypair.json>" \
  --program 5RVnqcHLmNHvWRHWRX9XbmSdkPGV4c825J19k3evDjJY --aralik-slot 50
```

The client uses `client/idl/fitil_deneme.json` and writes raw JSON and a Markdown summary under `results/`. The interval argument sets the expected cadence for analysis. Changing the timer itself requires rebuilding the program.

The client cleans up after the run. If interrupted with an open state account, run cleanup with the same signer and program.

```sh
node client/olc.mjs --anahtar "<path-to-devnet-keypair.json>" \
  --program 5RVnqcHLmNHvWRHWRX9XbmSdkPGV4c825J19k3evDjJY --aralik-slot 50 --temizle
```

## Build and deploy your own copy

For a fresh deployment, use your program keypair’s public address in `program/Anchor.toml`, `declare_id!` in `program/programs/fitil-deneme/src/lib.rs` and the IDL’s `address` field. Use the same address for measurement. Set the Anchor wallet placeholder locally if using Anchor CLI.

The Agave 4.5 devnet rejected SBPF v0 deployment during the experiment. Build for v3 with the Solana SBF tools.

```sh
(cd program && cargo build-sbf --tools-version v1.58 --arch v3)
```

The uploader writes the binary in chunks and verifies the bytes before deployment. Use `--esz 1` for sequential writes. The following command previews buffer creation (`--olustur`) and deployment (`--dagit`). Remove `--kuru` to submit to devnet with a funded payer and fresh buffer and program keypairs.

```sh
node uploader/yaz.mjs --so program/target/deploy/fitil_deneme.so --esz 1 \
  --anahtar "<path-to-devnet-keypair.json>" \
  --olustur --buffer-anahtar "<path-to-buffer-keypair.json>" \
  --dagit --program-anahtar "<path-to-program-keypair.json>" --kuru
```

For an upgrade, use the upgrade authority and a fresh buffer. Remove `--kuru` after checking the preview.

```sh
node uploader/yaz.mjs --so program/target/deploy/fitil_deneme.so --esz 1 \
  --anahtar "<path-to-upgrade-authority-keypair.json>" \
  --buffer-anahtar "<path-to-buffer-keypair.json>" \
  --yukselt --program "<your-devnet-program-id>" --kuru
```
