use anchor_lang::prelude::*;

use crate::MeasurementError;

pub const ORACLE_PROGRAM_ID: Pubkey = pubkey!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
const FEED_DISCRIMINATOR: [u8; 8] = [234, 161, 14, 36, 172, 239, 15, 232];
const MAX_AGE_SECONDS: i64 = 3;

#[derive(AnchorDeserialize, AnchorSerialize, Eq, PartialEq)]
enum VerificationLevel {
    Partial { num_signatures: u8 },
    Full,
}

#[derive(AnchorDeserialize, AnchorSerialize)]
struct PriceFeedMessage {
    feed_id: [u8; 32],
    price: i64,
    conf: u64,
    exponent: i32,
    publish_time: i64,
    prev_publish_time: i64,
    ema_price: i64,
    ema_conf: u64,
}

#[derive(AnchorDeserialize, AnchorSerialize)]
struct OraclePriceUpdate {
    write_authority: Pubkey,
    verification_level: VerificationLevel,
    price_message: PriceFeedMessage,
    posted_slot: u64,
}

pub struct Price {
    pub mantissa: i64,
    pub publish_time: i64,
}

pub fn read_feed(info: &AccountInfo, expected: Pubkey) -> Result<Price> {
    require_keys_eq!(*info.key, expected, MeasurementError::InvalidFeed);
    require_keys_eq!(
        *info.owner,
        ORACLE_PROGRAM_ID,
        MeasurementError::InvalidFeed
    );
    let data = info.try_borrow_data()?;
    let mut body = data
        .strip_prefix(&FEED_DISCRIMINATOR)
        .ok_or(MeasurementError::InvalidFeed)?;
    let update = OraclePriceUpdate::deserialize(&mut body)
        .map_err(|_| error!(MeasurementError::InvalidFeed))?;
    let message = update.price_message;
    require!(
        message.feed_id == expected.to_bytes()
            && update.verification_level == VerificationLevel::Full
            && update.posted_slot > 0
            && message.price > 0
            && message.publish_time > 0,
        MeasurementError::InvalidFeed
    );
    Ok(Price {
        mantissa: scaled(message.price, message.exponent).ok_or(MeasurementError::InvalidFeed)?,
        publish_time: message.publish_time,
    })
}

pub fn is_fresh(now: i64, publish_time: i64) -> bool {
    now.checked_sub(publish_time)
        .is_some_and(|age| (0..=MAX_AGE_SECONDS).contains(&age))
}

pub fn scaled(n: i64, exp: i32) -> Option<i64> {
    // MagicBlock Lazer reports decimal places as positive values.
    // Signed Pyth exponents represent the same precision with a minus sign.
    let decimals = exp.unsigned_abs();
    if decimals > 12 || n <= 0 {
        return None;
    }
    n.checked_mul(10i64.pow(12 - decimals))
}
pub fn fresh_pair(now: i64, a: i64, b: i64) -> bool {
    is_fresh(now, a) && is_fresh(now, b) && a.abs_diff(b) <= 2
}

pub fn read_pair(
    now: i64,
    feeds: [&AccountInfo; 2],
    expected: [Pubkey; 2],
) -> Option<wickwar_engine::OraclePair> {
    let a = read_feed(feeds[0], expected[0]).ok()?;
    let b = read_feed(feeds[1], expected[1]).ok()?;
    fresh_pair(now, a.publish_time, b.publish_time).then_some(wickwar_engine::OraclePair {
        prices: [a.mantissa, b.mantissa],
        published: [a.publish_time, b.publish_time],
    })
}

#[cfg(test)]
pub(super) fn test_feed_data(feed: Pubkey, price: i64, time: i64) -> Vec<u8> {
    let update = OraclePriceUpdate {
        write_authority: Pubkey::default(),
        verification_level: VerificationLevel::Full,
        price_message: PriceFeedMessage {
            feed_id: feed.to_bytes(),
            price,
            conf: 1,
            exponent: 8,
            publish_time: time,
            prev_publish_time: time - 1,
            ema_price: price,
            ema_conf: 1,
        },
        posted_slot: 1,
    };
    let mut bytes = FEED_DISCRIMINATOR.to_vec();
    update.serialize(&mut bytes).unwrap();
    bytes
}
