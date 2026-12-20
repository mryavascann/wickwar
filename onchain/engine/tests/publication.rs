use wickwar_engine::*;

fn quote(published: [i64; 2]) -> Option<OraclePair> {
    Some(OraclePair {
        prices: [100, 200],
        published,
    })
}

#[test]
fn each_feed_has_a_monotonic_watermark_for_accepted_pairs_only() {
    let mut game = Game::start(0, 0);
    let mut seats = [ChoiceState::default(); 2];
    let mut tick = |game: &mut Game, slot, time, published| {
        game.tick_oracle(&mut seats, SELECT_SLOTS + slot, time, quote(published), UP)
    };
    assert!(tick(&mut game, 0, 8, [8, 8]));
    assert!(tick(&mut game, 1, 10, [9, 10]));
    assert_eq!(game.last_published, [9, 10]);
    assert!(!tick(&mut game, 1, 11, [11, 11]));
    assert!(tick(&mut game, 2, 11, [10, 9]));
    assert!(tick(&mut game, 3, 11, [8, 10]));
    assert_eq!(game.last_published, [9, 10]);
    assert_eq!(game.stale[0], 2);
    assert!(tick(&mut game, 4, 11, [9, 10]));
    assert!(tick(&mut game, 5, 11, [11, 10]));
    assert_eq!(game.last_published, [11, 10]);
    assert_eq!(game.stale[0], 2);
    assert_eq!(game.fresh_bits[0], 0b110010);
}

#[test]
fn opening_requires_both_publications_after_the_actual_lock() {
    let mut game = Game::start(0, 0);
    let mut seats = [ChoiceState::default(); 2];
    let lock = SELECT_SECONDS + 1;
    for (i, published) in [
        [lock, lock],
        [lock, lock + 1],
        [lock + 1, lock],
        [lock - 1, lock + 1],
    ]
    .into_iter()
    .enumerate()
    {
        assert!(game.tick_oracle(
            &mut seats,
            SELECT_SLOTS + i as u64,
            lock + i.min(1) as i64,
            quote(published),
            UP,
        ));
        assert_eq!(game.lock_time, lock);
        assert_eq!(game.phase, OPENING);
        assert_eq!(game.open[0], [0, 0]);
    }
    assert!(game.tick_oracle(
        &mut seats,
        SELECT_SLOTS + 4,
        lock + 2,
        quote([lock + 1, lock + 2]),
        UP,
    ));
    assert_eq!(game.phase, CANDLE);
    assert_eq!(game.open[0], [100, 200]);
    assert_eq!(game.fresh_bits[0], 0b10000);
}

#[test]
fn a_feed_stuck_at_lock_expires_at_the_original_deadline() {
    let mut game = Game::start(0, 0);
    let mut seats = [ChoiceState::default(); 2];
    let lock = SELECT_SECONDS;
    for offset in 0..=OPEN_GRACE_SECONDS {
        assert!(game.tick_oracle(
            &mut seats,
            SELECT_SLOTS + offset as u64,
            lock + offset,
            quote([lock, lock]),
            UP,
        ));
    }
    assert_eq!((game.phase, game.invalid_reason), (DONE, NO_OPEN));
}
