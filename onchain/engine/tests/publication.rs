use wickwar_engine::*;

fn quote(published: [i64; 2]) -> Option<OraclePair> {
    Some(OraclePair {
        prices: [100, 200],
        published,
    })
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
