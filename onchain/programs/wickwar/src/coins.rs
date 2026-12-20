use super::*;

#[derive(Clone, Copy)]
pub(super) struct Coin {
    mainnet_mint: Pubkey,
    #[cfg(not(feature = "mainnet"))]
    test_mint: Pubkey,
    #[cfg(not(feature = "mainnet"))]
    decimals: u8,
    pub min_stake: u64,
    pub feed: Pubkey,
    #[cfg(not(feature = "mainnet"))]
    pub faucet_tokens: u64,
}

pub(super) const COINS: [Coin; 6] = [
    Coin {
        min_stake: 500_000_000,
        mainnet_mint: pubkey!("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("4uy1XvcLqafpSLxu4EYufaf3wPScWgiZNSEF21gKLTtz"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 5,
        feed: pubkey!("4WWpu2fva3uZjmZS95fezYFfoydmYi3PU7ApnqG9cYss"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 10_000_000,
    },
    Coin {
        min_stake: 3_000_000,
        mainnet_mint: pubkey!("2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("7uXD6Crp5rtxfrnn5pfBP1U1iLq3pmgCc6Ug7L5EBmsS"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 6,
        feed: pubkey!("4guYu7di8tSfFgt7hWntxr2v4ZJLf6yp4X8Dq7ECEbqW"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 10_000,
    },
    Coin {
        min_stake: 100_000,
        mainnet_mint: pubkey!("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("A7cbcaubvET8kSy1X2FEpJq9YCskCWqbbXWxNFbRKDqx"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 6,
        feed: pubkey!("Cy6KSY9DCcJ5HiKL3H4ir6XiSC1PczCCJj7LEe9Y8A7x"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 173,
    },
    Coin {
        min_stake: 400_000_000,
        mainnet_mint: pubkey!("7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("Z8BXcLti7f9jFfPFmM6j8TULXDzZjrYcTw3Egu9xPFj"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 9,
        feed: pubkey!("AuiyyRtjbTfrnoALr48n8yzXTNYN96Q2Rrh9bBirLHdc"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 818,
    },
    Coin {
        min_stake: 150_000,
        mainnet_mint: pubkey!("9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("6GkQPxccz8xUoWFLJhjuKPQVgkwkQg2qYAcWxBu97HH2"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 6,
        feed: pubkey!("CVFcoSKcJZGMDv9xJWNERXxHjs7KcT3RYBPLCHdG2Jok"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 301,
    },
    Coin {
        min_stake: 4_000_000,
        mainnet_mint: pubkey!("MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5"),
        #[cfg(not(feature = "mainnet"))]
        test_mint: pubkey!("9B938UhB7GTibHJ31uuuS2a4kQdKjHaYgxA5dZDrCazh"),
        #[cfg(not(feature = "mainnet"))]
        decimals: 5,
        feed: pubkey!("2rJdmzvSY6AAH5DvE2rXsMtg8nfLkuwTmGz9eMTGu6BM"),
        #[cfg(not(feature = "mainnet"))]
        faucet_tokens: 75_308,
    },
];

impl Coin {
    pub fn mint(self) -> Pubkey {
        #[cfg(feature = "mainnet")]
        return self.mainnet_mint;
        #[cfg(not(feature = "mainnet"))]
        return self.test_mint;
    }
}

pub(super) fn index(mint: Pubkey) -> Option<usize> {
    COINS.iter().position(|coin| coin.mint() == mint)
}

pub(super) fn checked_index(mint: Pubkey) -> Result<usize> {
    index(mint).ok_or_else(|| error!(MeasurementError::InvalidMintPair))
}

pub(super) fn pair_for(a: Pubkey, b: Pubkey) -> Option<[usize; 2]> {
    if a == b {
        return None;
    }
    match (index(a), index(b)) {
        (Some(i), Some(j)) => Some([i.min(j), i.max(j)]),
        // Disposable devnet E2E pairs retain the original market.
        #[cfg(not(feature = "mainnet"))]
        (None, None)
            if COINS
                .iter()
                .all(|coin| ![a, b].contains(&coin.mainnet_mint)) =>
        {
            Some([0, 1])
        }
        _ => None,
    }
}

pub(super) fn check_stakes(a: Pubkey, b: Pubkey, stake: [u64; 2]) -> Result<()> {
    // Disposable devnet mints use the BONK/PENGU market in seat order.
    for (seat, mint) in [a, b].into_iter().enumerate() {
        require!(
            stake[seat] >= COINS[index(mint).unwrap_or(seat)].min_stake,
            MeasurementError::BadStake
        );
    }
    Ok(())
}

pub(super) fn feeds(pair: [usize; 2]) -> [Pubkey; 2] {
    pair.map(|i| COINS[i].feed)
}

#[cfg(not(feature = "mainnet"))]
pub(super) fn test_decimals(index: u8) -> Result<u8> {
    COINS
        .get(usize::from(index))
        .map(|coin| coin.decimals)
        .ok_or_else(|| error!(MeasurementError::InvalidMintPair))
}
