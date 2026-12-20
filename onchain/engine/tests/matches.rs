use serde_json::{json, Value};
use wickwar_engine::*;

const OPEN: Option<[i64; 2]> = Some([1_000_000, 1_000_000]);
const S: u64 = SELECT_SLOTS;
const T: i64 = SELECT_SECONDS;

fn winner(label: &Value) -> u8 {
    match label.as_str() {
        Some("A") => A,
        Some("B") => B,
        Some("draw") => DRAW,
        None if label.is_null() => 0,
        _ => panic!("unknown result"),
    }
}

#[test]
fn thresholds_match_spec() {
    let lines: std::collections::BTreeMap<String, [i32; 3]> =
        serde_json::from_str(include_str!("../../../spec/lines.json")).unwrap();
    let shipped: std::collections::BTreeMap<String, [i32; 3]> =
        serde_json::from_str(include_str!("../../../app/src/data/lines.json")).unwrap();
    assert_eq!(shipped, lines);
    assert_eq!(lines.len(), 15);
    for i in 0..6 {
        for j in i + 1..6 {
            assert_eq!(pair_lines(i, j), lines[&format!("{i}-{j}")]);
        }
    }
    assert_eq!(pair_lines(0, 1), UP);
    assert_eq!(pair_lines(0, 1), DOWN);
}

#[test]
fn candle_scoring_uses_the_pair_thresholds_it_receives() {
    let mut game = Game::start(0, 0);
    let mut choices = [ChoiceState::default(); 2];
    assert!(game.choose(&mut choices[0], 1, 1, 1));
    assert!(game.tick(&mut choices, S, T, OPEN));
    let thresholds = [200, 400, 600];
    assert!(game.tick_with_thresholds(
        &mut choices,
        S + CANDLE_SLOTS,
        T + 1,
        Some([1_000_150, 1_000_000]),
        thresholds,
        thresholds,
    ));
    assert_eq!(game.high[0], 150);
    assert_eq!(game.hits[0], [false, true]);
    assert_eq!(game.winners[0], B);
}

#[test]
fn golden_matches() {
    let matches = include_str!("../../../spec/golden-matches.json");
    assert_eq!(matches, include_str!("../../spec/golden-matches.json"));
    let cases: Vec<Value> = serde_json::from_str(matches).unwrap();
    assert_eq!(cases.len(), 28);
    for case in cases {
        let name = &case["name"];
        assert_eq!(case["up"], json!(UP), "{name}");
        assert_eq!(case["down"], json!(DOWN), "{name}");
        let mut game = Game::start(1, 1);
        let mut choices = [ChoiceState::default(); 2];
        for (index, c) in case["candles"].as_array().unwrap().iter().enumerate() {
            assert_eq!(game.phase, SELECT, "{name}");
            assert_eq!(game.round as usize, index);
            let lines: [i8; 2] = serde_json::from_value(c["lines"].clone()).unwrap();
            for (choice, line) in choices.iter_mut().zip(lines) {
                assert!(
                    game.choose(choice, line, game.start_slot, game.start_time),
                    "{name}"
                );
            }
            let slot = game.start_slot + S;
            let time = game.start_time + T;
            assert!(game.tick(&mut choices, slot, time, OPEN));
            let u = c["U"].as_i64().unwrap();
            let d = c["D"].as_i64().unwrap();
            for i in 1..=40 {
                let price = if i == 1 { 1_000_000 + u } else { 1_000_000 - d };
                assert!(game.tick(
                    &mut choices,
                    slot + 50 * i,
                    time + i as i64 / 2,
                    Some([price, 1_000_000]),
                ));
            }
            assert_eq!(game.lines[index], lines, "{name}");
            assert_eq!(json!(game.hits[index]), c["hits"], "{name}");
            assert_eq!(game.winners[index], winner(&c["winner"]), "{name}");
            assert_eq!(json!(game.score), c["score"], "{name}");
        }
        let expected = &case["expected"];
        assert_eq!(game.phase, DONE, "{name}");
        assert_eq!(json!(game.round == 3), expected["overtime"], "{name}");
        assert_eq!(json!(game.sums), expected["sums"], "{name}");
        assert_eq!(json!(game.score), expected["score"], "{name}");
        assert_eq!(game.result, winner(&expected["winner"]), "{name}");
    }
}

#[test]
fn payment_conservation() {
    for amount in (0..=10_000).chain([u64::MAX, u64::MAX - 1]) {
        let (winner, fee) = split(amount);
        assert_eq!(fee as u128, amount as u128 * 3 / 100);
        assert_eq!(winner.checked_add(fee), Some(amount));
    }
    assert_eq!(split(101), (98, 3));
}

#[test]
fn ratio_is_signed_and_truncated_towards_zero() {
    assert_eq!(ppm([10, 3], [20, 6]), Some(0));
    assert_eq!(ppm([10, 3], [20, 9]), Some(-333333));
    assert_eq!(ppm([7, 2], [14, 3]), Some(333333));
    assert_eq!(ppm([1, 1], [0, 1]), None);
    assert_eq!(ppm([1, 1], [i64::MAX, 1]), None);
}

#[test]
fn auto_selection_uses_integer_weights() {
    assert_eq!(auto_line(0, 0, 0), Some(0));
    assert_eq!(auto_line(0, 1, 0), Some(0));
    assert_eq!(auto_line(0, 0, 1), Some(1));
    assert_eq!(auto_line(1 << 4, 0, 1), Some(2));
    assert_eq!(auto_line((1 << 3) | (1 << 4), 2, 0), Some(-1));
    assert_eq!(auto_line(127, 0, 0), None);
}

#[test]
fn lock_requires_both_clocks() {
    for (slot, time) in [(S - 1, T), (S, T - 1)] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        g.tick(&mut c, slot, time, None);
        assert_eq!(g.phase, SELECT);
        assert!(g.choose(&mut c[0], 1, slot, time));
        assert!(!g.choose(&mut c[0], 2, S, T));
    }
}

#[test]
fn stale_open_locks_once_and_starts_candle_on_fresh_tick() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    assert!(g.choose(&mut c[0], 2, 1, 1));
    assert!(g.tick(&mut c, S, T, None));
    assert_eq!((g.phase, c[0].locked, c[1].locked), (OPENING, 2, 0));
    assert!(!g.choose(&mut c[0], 1, S + 1, T));
    let locked = c;
    assert!(g.tick(&mut c, S + 50, T + 1, OPEN));
    assert_eq!(locked, c);
    assert_eq!((g.phase, g.start_slot, g.start_time), (CANDLE, S + 50, T + 1));
    assert_eq!(g.open[0], OPEN.unwrap());
    assert_eq!((g.count[0], g.stale[0], g.lines[0]), (0, 0, [NONE; 2]));
    assert_eq!((g.tick_count, g.fresh_bits[0]), (2, 2));
}

#[test]
fn grace_expires_from_selection_deadline() {
    for (time, price, reason) in [(T + 3, None, 1), (T + 3, OPEN, 0), (T + 4, OPEN, 1)] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        for t in T..T + 3 {
            assert!(g.tick(&mut c, S + 100 * (t - T) as u64, t, None));
            assert_eq!(g.phase, OPENING);
        }
        assert!(g.tick(&mut c, S + 400, time, price));
        assert_eq!(g.invalid_reason, reason);
        if reason == 1 {
            assert_eq!((g.phase, g.result), (DONE, INVALID));
            assert!(!g.tick(&mut c, S + 500, T + 5, OPEN));
        } else {
            assert_eq!(g.phase, CANDLE);
        }
    }
}

#[test]
fn grace_applies_through_overtime() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    for round in 0..4 {
        assert_eq!(g.round, round);
        let (s, t) = (g.start_slot + S, g.start_time + T);
        assert!(g.tick(&mut c, s, t, None));
        assert!(g.tick(&mut c, s + 50, t + 1, OPEN));
        assert_eq!(g.phase, CANDLE);
        assert!(g.tick(&mut c, s + 2050, t + 2, OPEN));
    }
    assert_eq!(g.result, DRAW);
}

#[test]
fn lock_failure_is_distinct_from_missing_prices() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    c[0].burned = 127;
    assert!(g.tick(&mut c, S, T, None));
    assert_eq!((g.result, g.invalid_reason), (INVALID, 2));
}

#[test]
fn private_until_close_and_burned_per_player() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    for line in [i8::MIN, -4, 4, NONE, i8::MAX] {
        assert!(!g.choose(&mut c[0], line, 1, 0));
    }
    assert!(g.choose(&mut c[0], 2, 1, 0));
    assert!(g.choose(&mut c[0], -2, 2, 1));
    assert!(g.tick(&mut c, S, T, OPEN));
    assert_eq!((c[0].locked, c[1].locked), (-2, 0));
    assert_eq!(g.phase, CANDLE);
    assert!(!g.choose(&mut c[0], 3, S + 50, T));
    for i in 1..=39 {
        assert!(g.tick(
            &mut c,
            S + i * 50,
            T + i as i64 / 2,
            Some([999_737, 1_000_000])
        ));
        assert!(!g.tick(&mut c, S + i * 50, T + i as i64 / 2, OPEN));
        assert_eq!(g.lines[0], [NONE, NONE]);
    }
    assert!(g.tick(&mut c, S + 2000, T + 20, Some([1_000_443, 1_000_000])));
    assert_eq!((g.high[0], g.low[0]), (443, -263));
    assert_eq!(g.samples[0][39], 443);
    assert_eq!(g.lines[0], [-2, 0]);
    assert_eq!(g.score, [1, 0]);
    assert_eq!(g.phase, SELECT);
    // The next selection opens after the reveal pause, on both clocks.
    assert_eq!(
        (g.start_slot, g.start_time),
        (S + 2000 + REVEAL_SLOTS, T + 20 + REVEAL_SECONDS)
    );
    assert!(!g.choose(&mut c[1], -2, S + 2000, T + 20));
    assert!(!g.choose(&mut c[1], -2, g.start_slot, g.start_time - 1));
    assert!(g.tick(&mut c, S + 2050, T + 21, OPEN));
    assert_eq!(g.phase, SELECT);
    let (s, t) = (g.start_slot, g.start_time);
    assert!(!g.choose(&mut c[0], -2, s, t));
    assert!(g.choose(&mut c[1], -2, s, t));
    assert!(g.choose(&mut c[0], 2, s, t));
}

#[test]
fn a_match_opens_after_the_intro_and_selection_lasts_eight_seconds() {
    assert_eq!((SELECT_SECONDS, SELECT_SLOTS), (8, 800));
    let mut g = Game::begin(1_000, 50);
    let mut c = [ChoiceState::default(); 2];
    assert_eq!(g.phase, SELECT);
    let (s, t) = (1_000 + INTRO_SLOTS, 50 + INTRO_SECONDS);
    assert_eq!((g.start_slot, g.start_time), (s, t));
    assert!(!g.choose(&mut c[0], 1, 1_000, 50));
    assert!(g.tick(&mut c, 1_100, 51, OPEN));
    assert_eq!(g.phase, SELECT);
    assert!(!g.choose(&mut c[0], 1, s, t - 1));
    assert!(g.choose(&mut c[0], 1, s, t));
    assert!(g.choose(&mut c[1], -1, s + S - 1, t + T));
    assert!(g.tick(&mut c, s + S - 50, t + T - 1, OPEN));
    assert_eq!(g.phase, SELECT);
    assert!(g.tick(&mut c, s + S, t + T, OPEN));
    assert_eq!((g.phase, c[0].locked, c[1].locked), (CANDLE, 1, -1));
}

#[test]
fn stale_boundary_and_sample_limit() {
    for stale in [10, 11] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        assert!(g.tick(&mut c, S, T, OPEN));
        for i in 1..=40 {
            let p = if i > 1 && i <= stale + 1 {
                None
            } else {
                Some([1_000_138, 1_000_000])
            };
            assert!(g.tick(&mut c, S + i * 50, T + i as i64 / 2, p));
        }
        assert_eq!(g.samples[0][1], 138);
        assert_eq!(g.stale[0], stale as u8);
        assert_eq!(g.invalid_reason, if stale == 10 { 0 } else { 4 });
        assert_eq!(g.result, if stale == 10 { 0 } else { INVALID });
    }
}

#[test]
fn tick_gap_and_slot_limit() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    assert!(g.tick(&mut c, S, T, OPEN));
    let mut delayed = g;
    assert!(delayed.tick(&mut c, S + 700, T + 7, OPEN));
    assert_eq!((delayed.result, delayed.invalid_reason), (INVALID, 3));
    for i in 1..=4 {
        assert!(g.tick(&mut c, S + 500 * i, T + i as i64 * 6, OPEN));
    }
    assert_eq!((g.count[0], g.phase), (4, SELECT));
}

#[test]
fn invalid_math_and_round_have_separate_reasons() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    assert!(g.tick(&mut c, S, T, OPEN));
    let mut bad_round = g;
    bad_round.round = 4;
    assert!(bad_round.tick(&mut c, S + 50, T + 1, OPEN));
    assert_eq!(bad_round.invalid_reason, 6);
    assert!(g.tick(&mut c, S + 50, T + 1, Some([i64::MAX, 1])));
    assert_eq!(g.invalid_reason, 5);
}
