use super::*;
use crate::oracle::ORACLE_PROGRAM_ID;

fn sample(time: i64, bonk: i64, pengu: i64, fresh: bool) -> TickSample {
    TickSample {
        slot: time as u64 * 100,
        unix_timestamp: time,
        bonk_price: bonk,
        pengu_price: pengu,
        bonk_publish_time: time - 1,
        pengu_publish_time: time - 2,
        fresh,
    }
}

#[test]
fn samples_preserve_extrema_and_log_stale_ticks() {
    let mut state = State::default();
    state.record(sample(40, 1, 2, true));
    state.record(sample(42, 9, 2, false));
    state.record(sample(44, 3, 2, true));
    state.record(sample(60, 1, 1, false));
    assert_eq!(state.tick_count, 4);
    assert_eq!(state.ticks.len(), 4);
    assert!(!state.ticks[1].fresh);
    assert_eq!(state.candle_count, 1);
    let candle = state.candles[0];
    assert_eq!(candle.start_timestamp, 40);
    assert_eq!(candle.sample_count, 2);
    assert_eq!(candle.high, 3 * RATIO_SCALE / 2);
    assert_eq!(candle.low, RATIO_SCALE / 2);
    assert_eq!(state.active_candle.start_timestamp, 60);
    assert_eq!(state.active_candle.sample_count, 0);
}

#[test]
fn both_rings_wrap_and_fit_the_account() {
    let mut state = State::default();
    for i in 0..70 {
        state.record(sample(i * 20, 1, 1, true));
    }
    assert_eq!(state.tick_count, 70);
    assert_eq!(state.ticks.len(), 64);
    assert_eq!(state.ticks[5].unix_timestamp, 69 * 20);
    assert_eq!(state.candle_count, 69);
    assert_eq!(state.candles.len(), 32);
    assert_eq!(state.candles[4].start_timestamp, 68 * 20);
    let mut account_data = Vec::new();
    state.try_serialize(&mut account_data).unwrap();
    assert_eq!(account_data.len(), 8 + State::INIT_SPACE);
}

#[test]
fn freshness_rejects_future_and_stale_publications() {
    assert!(is_fresh(100, 100));
    assert!(is_fresh(100, 97));
    assert!(!is_fresh(100, 96));
    assert!(!is_fresh(100, 101));
    assert!(!is_fresh(i64::MAX, i64::MIN));
}

#[test]
fn pinned_feed_addresses_match_the_oracle_seeds() {
    for (id, expected) in [(b"9".as_slice(), BONK_FEED), (b"97".as_slice(), PENGU_FEED)] {
        let (derived, _) =
            Pubkey::find_program_address(&[b"price_feed", b"pyth-lazer", id], &ORACLE_PROGRAM_ID);
        assert_eq!(derived, expected);
    }
}
