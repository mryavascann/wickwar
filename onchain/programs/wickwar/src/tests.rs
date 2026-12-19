use super::*;

#[test]
fn only_bound_sessions_and_wallets_can_start_a_delegated_match() {
    let room = Room {
        a: Pubkey::new_unique(),
        b: Pubkey::new_unique(),
        session_a: Pubkey::new_unique(),
        session_b: Pubkey::new_unique(),
        phase: DELEGATED,
        created_at: 100,
        ..Room::default()
    };
    for key in [room.a, room.b, room.session_a, room.session_b] {
        assert!(room.can_start(key, 219));
        assert!(!room.can_start(key, 220));
    }
    assert!(!room.can_start(Pubkey::new_unique(), 110));
    let joined = Room {
        phase: JOINED,
        ..room
    };
    assert!(!joined.can_start(joined.session_a, 110));
}

#[test]
fn test_mints_and_faucet_are_devnet_only() {
    assert!(drip::amount(2).is_err());
    assert!(drip::amount(255).is_err());
    if cfg!(feature = "mainnet") {
        assert!(drip::enabled().is_err());
        assert!(drip::amount(0).is_err());
        assert!(drip::amount(1).is_err());
    } else {
        drip::enabled().unwrap();
        assert_eq!(drip::amount(0).unwrap(), 10_000_000 * 100_000);
        assert_eq!(drip::amount(1).unwrap(), 10_000 * 1_000_000);
    }
}

#[test]
fn faucet_requires_the_callers_ata() {
    let caller = Pubkey::new_unique();
    let mint = Pubkey::new_unique();
    let ata = funds::recipient(caller, mint);
    assert!(drip::check_destination(caller, mint, ata).is_ok());
    assert!(drip::check_destination(Pubkey::new_unique(), mint, ata).is_err());
    assert!(drip::check_destination(caller, Pubkey::new_unique(), ata).is_err());
    assert!(drip::check_destination(caller, mint, Pubkey::new_unique()).is_err());
}

#[test]
fn room_mint_pairs() {
    let bonk = pubkey!("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    let pengu = pubkey!("2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv");
    let other = Pubkey::new_unique();
    let another = Pubkey::new_unique();
    assert!(funds::valid_pair(bonk, pengu));
    assert!(funds::valid_pair(pengu, bonk));
    for mint in [bonk, pengu, other] {
        assert!(!funds::valid_pair(mint, mint));
    }
    for (a, b) in [(bonk, other), (other, pengu), (other, another)] {
        #[cfg(feature = "mainnet")]
        assert!(!funds::valid_pair(a, b));
        #[cfg(not(feature = "mainnet"))]
        assert!(funds::valid_pair(a, b));
    }
}

#[test]
fn session_and_player_are_bound_to_one_seat() {
    let mut r = Room::default();
    r.a = Pubkey::new_unique();
    r.b = Pubkey::new_unique();
    r.session_a = Pubkey::new_unique();
    r.session_b = Pubkey::new_unique();
    assert!(r.authorized(0, r.a));
    assert!(r.authorized(1, r.session_b));
    assert!(!r.authorized(0, r.session_b));
    assert!(!r.authorized(2, r.b));
    assert_eq!(ordered(r.a, r.b), ordered(r.b, r.a));
}
#[test]
fn oracle_units_and_age() {
    assert_eq!(oracle::scaled(20422, 10), Some(2_042_200));
    assert_eq!(oracle::scaled(340973, 8), Some(3_409_730_000));
    assert_eq!(oracle::scaled(2, 13), None);
    assert_eq!(oracle::scaled(2, i32::MIN), None);
    assert_eq!(oracle::scaled(2, -8), Some(20000));
    assert_eq!(oracle::scaled(2, -13), None);
    assert_eq!(oracle::scaled(i64::MAX, -6), None);
    assert!(oracle::fresh_pair(100, 97, 99));
    assert!(!oracle::fresh_pair(100, 97, 100));
    assert!(!oracle::fresh_pair(100, 96, 97));
    assert!(!oracle::fresh_pair(100, 101, 101));
}
#[test]
fn room_roundtrip() {
    let mut game = engine::Game::start(17, 12);
    let mut choices = [engine::ChoiceState::default(); 2];
    game.tick(&mut choices, 20, 13, Some([1, 1]));
    game.tick(&mut choices, 417, 19, None);
    let saved = Board::from(game);
    let mut bytes = Vec::new();
    saved.serialize(&mut bytes).unwrap();
    assert_eq!(bytes.len(), Board::INIT_SPACE);
    let decoded = Board::try_from_slice(&bytes).unwrap();
    let restored = engine::Game::from(&decoded);
    assert_eq!(restored.start_slot, 17);
    assert_eq!(restored.invalid_reason, 1);
    assert_eq!(restored.tick_count, 2);
    assert_eq!(restored.fresh_bits[0], 1);
    let mut room = Room::default();
    room.invalidate(engine::TIMEOUT);
    assert_eq!(room.game.invalid_reason, 7);
    assert!(Room::INIT_SPACE < 2048);
}
#[test]
fn tick_layout() {
    let (m, d) = scheduled_tick(Pubkey::new_unique(), Pubkey::new_unique());
    assert_eq!(m.len(), 12);
    assert_eq!(d, crate::instruction::Tick::DISCRIMINATOR);
}
#[test]
fn league_counts_one_decisive_result_per_pair() {
    let mut league = League { net: [0, 0] };
    let mut pair = Pair { counted: false };
    for result in [engine::DRAW, engine::INVALID, engine::B, engine::A] {
        league.record(&mut pair, result);
    }
    assert_eq!(league.net, [-1, 1]);
    assert!(pair.counted);
}

#[test]
fn oracle_addresses_are_price_feeds() {
    for (id, expected) in [(b"9".as_slice(), BONK_FEED), (b"97".as_slice(), PENGU_FEED)] {
        let (derived, _) = Pubkey::find_program_address(
            &[b"price_feed", b"pyth-lazer", id],
            &oracle::ORACLE_PROGRAM_ID,
        );
        assert_eq!(derived, expected);
    }
}

#[test]
fn hydra_schedule_matches_anchor_metas() {
    use anchor_lang::ToAccountMetas;
    let room = Pubkey::new_unique();
    let crank = Pubkey::new_unique();
    let (m, _) = scheduled_tick(room, crank);
    let choice =
        |n: u8| Pubkey::find_program_address(&[b"choice", room.as_ref(), &[n]], &crate::ID).0;
    let expected = crate::accounts::Tick {
        room,
        choice_a: choice(0),
        choice_b: choice(1),
        instructions_sysvar: Instructions::id(),
        bonk: BONK_FEED,
        pengu: PENGU_FEED,
        crank,
        vault: EPHEMERAL_VAULT_ID,
        magic_program: MAGIC_PROGRAM_ID,
        hydra_program: hydra_api::ephemeral::ID,
        magic_context: MAGIC_CONTEXT_ID,
        magic_fee_vault: FEE_VAULT,
    }
    .to_account_metas(None);
    assert_eq!(m.len(), expected.len());
    for (meta, actual) in m.iter().zip(expected) {
        assert_eq!(meta.pubkey, actual.pubkey.to_bytes());
        assert_eq!(meta.is_writable, actual.is_writable);
        assert!(!actual.is_signer);
    }
    assert!(m[6].is_writable);
}
#[test]
fn payout_address_matches_spl_client() {
    let mint = pubkey!("So11111111111111111111111111111111111111112");
    assert_eq!(
        funds::recipient(Pubkey::default(), mint),
        pubkey!("aqxoAhCwpy3oB1BpNw9hL1HdLYLgPpbPjzxDrrQj3Fs")
    );
}
