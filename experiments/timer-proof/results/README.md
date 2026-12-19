# Which wicks did the timer catch?

On 19 December 2026 we ran two ten-minute trials on the [devnet program](https://explorer.solana.com/address/5RVnqcHLmNHvWRHWRX9XbmSdkPGV4c825J19k3evDjJY?cluster=devnet). Both timers kept their cadence. The faster timer cut disagreements with direct sampling from 17 to 3.

| Target | Ticks | Median interval | Longest gap | Price age, median / max (both feeds) | Lost ticks / candles | Touch agreement | Verdict |
|---|---:|---:|---:|---:|---:|---:|---|
| 2 s (200 slots) | 299 | 2 s | 2 s | 0 / 0 s | 0 / 0 | 169/186 (90.86%) | Fail |
| 0.5 s (50 slots) | 1,197 | 0.5 s | 0.5 s | 0 / 0 s | 0 / 0 | 183/186 (98.39%) | Pass |

We sampled BONK/PENGU directly every 250 ms (2,400 samples per run). For each 20-second candle we compared the program’s high and low with the reference high and low to decide which lines were touched. Six decisions (±1, ±2, ±3) across 31 candles give 186 comparisons. The first and last candles can be partial. The summaries list each run’s thresholds and candle values.

## Pass criteria recorded before each run

- **2 s**, 18 Dec 2026 at 23:05 Istanbul time. At least 290 ticks in 10 minutes, median interval ≤ 2.5 s, longest gap ≤ 6 s, price age at each tick ≤ 3 s and touch agreement ≥ 95% against direct sampling.
- **0.5 s**, 19 Dec 2026 at 17:07 Istanbul time. At least 1,160 ticks in 10 minutes, median interval ≤ 0.625 s (62.5 slots), longest gap ≤ 6 s, both price ages 0–3 s and touch agreement ≥ 95% against direct 250 ms sampling.

## Records

- **2 s** · [sonuc-2026-12-19T13-56-10.267Z.json](sonuc-2026-12-19T13-56-10.267Z.json) · [summary](ozet-2026-12-19T13-56-10.267Z.md)
- **0.5 s** · [sonuc-2026-12-19T14-17-55.394Z.json](sonuc-2026-12-19T14-17-55.394Z.json) · [summary](ozet-2026-12-19T14-17-55.394Z.md)

## Transactions

We checked all signatures with `getSignatureStatuses` and `searchTransactionHistory: true` at `https://api.devnet.solana.com` and `https://devnet-tee.magicblock.app`. Each finalized without error on the network shown. Explorer links cover Solana devnet transactions only.

| Action | Network | 2 s | 0.5 s |
|---|---|---|---|
| init | Solana devnet | [3MtrM2Pe…](https://explorer.solana.com/tx/3MtrM2PeCVsVYfqmCKrAPFqAW9x9zw276PYzzw5SAgppARtTS3FwTKJ9x5GNybhjwKZi4hGhAmYtgt84D7k8of44?cluster=devnet) | [5sX22ZDc…](https://explorer.solana.com/tx/5sX22ZDcV78xpBz1gtz7WYMGNjeYtCAnfuWe4yZV4vpCBF59pAgVVZk9GCicjoQGkS3v5k9snmQsx3UmFHDsY69B?cluster=devnet) |
| delegate | Solana devnet | [44AHMqrr…](https://explorer.solana.com/tx/44AHMqrryDv1uCF1p6W9Yd9LNrkC2JHSRRYvuV3NoZezrvijjTyDXJcLYpvPU1UCCBGde37348pEJLAkH6WoDfet?cluster=devnet) | [3zWH6Nuq…](https://explorer.solana.com/tx/3zWH6NuqXeJ6pRkhQM5waV6AvBeQKDbMiMFsS9xjNMwGdsEvzQaQKGKu2FKnfwzwy2ex7VQXpfajEtp6pWLwFcgG?cluster=devnet) |
| schedule | MagicBlock devnet TEE | `3jeZC8RrH95WEBYSz5iANJkgQXN5FGiB7S9n9dZgwBqute1DxCYuSWUyugG5sxBDi8nKxAgbhUDLfnNz9yMPZUZV` | `43RMq3En9CskSRMcih8ovwZfqDRd5ecCxBDjpnD5KSNbAyxB55V6FGtgKYFd8Uw8Kpe8FGqNkguJykzK5QRR2pP8` |
| cancel | MagicBlock devnet TEE | `28wEDFiuz1BCcXzPhLhxJFVQ81iFVGPSdACFVqA495fM2MVeE8WCBMXWs5jLcfULJXbkZBvaBSr29Xy2616YxwZ4` | `4UcvQQEpUpWLEWNpUmsxxzcCjkBsC1D3Y3HGTGgrzGnwdoewBsfZb9gxdS5XDTfoSxkHcqQHDVE2jEESWXqVBM9W` |
| undelegate | MagicBlock devnet TEE | `aaStTEuKadm6PgmecDFEiYhyaqpC2mMinLFRY8LJcQQ6NLnKB3XcX7oYAwBWnuepq5gLbkRK1pUWe6RdE8pCxJn` | `2QBdELrN5CsqtQXaEM4rRZ31ps65Nq7HrDkEBVKf41bkAQCMeBXLEhmbtJegDKKyie123vZ7XBS6nn7UWHkdHVzC` |
| close | Solana devnet | [2q5STsnH…](https://explorer.solana.com/tx/2q5STsnH5XbBh7NLda2UMVtCrehWdjcGQ8NiXb2KXito2pXnAFahBQLLhBUJNtF42Xosoj8nPKcWANMPDX5nmQK4?cluster=devnet) | [aZKYkWM8…](https://explorer.solana.com/tx/aZKYkWM8pJWu36ZTN93mWRGRgopEgUbh2aHrsCurjYoqwqf9jbnQkQTWdq5Qo3nmWaqHy1u5oVQY7WPyHvt6q1n?cluster=devnet) |
