use serde_json::{json, Value};
use wickwar_engine::*;

const OPEN: Option<[i64; 2]> = Some([1_000_000, 1_000_000]);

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
    let lines: [i32; 3] = serde_json::from_str(include_str!("../../../spec/lines.json")).unwrap();
    assert_eq!(UP, lines);
    assert_eq!(DOWN, lines);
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
            let slot = game.start_slot + 400;
            let time = game.start_time + 4;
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
    for (slot, time) in [(399, 4), (400, 3)] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        g.tick(&mut c, slot, time, None);
        assert_eq!(g.phase, SELECT);
        assert!(g.choose(&mut c[0], 1, slot, time));
        assert!(!g.choose(&mut c[0], 2, 400, 4));
    }
}

#[test]
fn stale_open_locks_once_and_starts_candle_on_fresh_tick() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    assert!(g.choose(&mut c[0], 2, 1, 1));
    assert!(g.tick(&mut c, 400, 4, None));
    assert_eq!((g.phase, c[0].locked, c[1].locked), (OPENING, 2, 0));
    assert!(!g.choose(&mut c[0], 1, 401, 4));
    let locked = c;
    assert!(g.tick(&mut c, 450, 5, OPEN));
    assert_eq!(locked, c);
    assert_eq!((g.phase, g.start_slot, g.start_time), (CANDLE, 450, 5));
    assert_eq!(g.open[0], OPEN.unwrap());
    assert_eq!((g.count[0], g.stale[0], g.lines[0]), (0, 0, [NONE; 2]));
    assert_eq!((g.tick_count, g.fresh_bits[0]), (2, 2));
}

#[test]
fn grace_expires_from_selection_deadline() {
    for (time, price, reason) in [(7, None, 1), (7, OPEN, 0), (8, OPEN, 1)] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        for t in 4..7 {
            assert!(g.tick(&mut c, 100 * t, t as i64, None));
            assert_eq!(g.phase, OPENING);
        }
        assert!(g.tick(&mut c, 800, time, price));
        assert_eq!(g.invalid_reason, reason);
        if reason == 1 {
            assert_eq!((g.phase, g.result), (DONE, INVALID));
            assert!(!g.tick(&mut c, 900, 9, OPEN));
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
        let (s, t) = (g.start_slot + 400, g.start_time + 4);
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
    assert!(g.tick(&mut c, 400, 4, None));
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
    assert!(g.tick(&mut c, 400, 4, OPEN));
    assert_eq!((c[0].locked, c[1].locked), (-2, 0));
    assert_eq!(g.phase, CANDLE);
    assert!(!g.choose(&mut c[0], 3, 450, 4));
    for i in 1..=39 {
        assert!(g.tick(
            &mut c,
            400 + i * 50,
            4 + i as i64 / 2,
            Some([999_737, 1_000_000])
        ));
        assert!(!g.tick(&mut c, 400 + i * 50, 4 + i as i64 / 2, OPEN));
        assert_eq!(g.lines[0], [NONE, NONE]);
    }
    assert!(g.tick(&mut c, 2400, 24, Some([1_000_443, 1_000_000])));
    assert_eq!((g.high[0], g.low[0]), (443, -263));
    assert_eq!(g.samples[0][39], 443);
    assert_eq!(g.lines[0], [-2, 0]);
    assert_eq!(g.score, [1, 0]);
    assert_eq!(g.phase, SELECT);
    assert!(!g.choose(&mut c[0], -2, 2400, 24));
    assert!(g.choose(&mut c[1], -2, 2400, 24));
    assert!(g.choose(&mut c[0], 2, 2400, 24));
}

#[test]
fn stale_boundary_and_sample_limit() {
    for stale in [10, 11] {
        let mut g = Game::start(0, 0);
        let mut c = [ChoiceState::default(); 2];
        assert!(g.tick(&mut c, 400, 4, OPEN));
        for i in 1..=40 {
            let p = if i > 1 && i <= stale + 1 {
                None
            } else {
                Some([1_000_138, 1_000_000])
            };
            assert!(g.tick(&mut c, 400 + i * 50, 4 + i as i64 / 2, p));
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
    assert!(g.tick(&mut c, 400, 4, OPEN));
    let mut delayed = g;
    assert!(delayed.tick(&mut c, 1100, 11, OPEN));
    assert_eq!((delayed.result, delayed.invalid_reason), (INVALID, 3));
    for i in 1..=4 {
        assert!(g.tick(&mut c, 400 + 500 * i, 4 + i as i64 * 6, OPEN));
    }
    assert_eq!((g.count[0], g.phase), (4, SELECT));
}

#[test]
fn invalid_math_and_round_have_separate_reasons() {
    let mut g = Game::start(0, 0);
    let mut c = [ChoiceState::default(); 2];
    assert!(g.tick(&mut c, 400, 4, OPEN));
    let mut bad_round = g;
    bad_round.round = 4;
    assert!(bad_round.tick(&mut c, 450, 5, OPEN));
    assert_eq!(bad_round.invalid_reason, 6);
    assert!(g.tick(&mut c, 450, 5, Some([i64::MAX, 1])));
    assert_eq!(g.invalid_reason, 5);
}
