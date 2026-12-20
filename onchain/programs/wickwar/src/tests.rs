use super::*;

#[test]
fn host_funds_half_of_three_sessions_in_addition_to_crank_costs() {
    assert_eq!(HOST_SHARE * 2, 3 * 3_000_000);
    let (metas, data) = scheduled_tick(Pubkey::new_unique(), Pubkey::default());
    let bytes = crank_account_size(region_len_for(metas.len(), data.len()));
    // Keep the offline e2e funding check in sync with Hydra and the SDK.
    assert_eq!(
        funds::room_top_up(ephemeral_rent(bytes as u32)),
        1_019_840 + HOST_SHARE
    );
}

#[test]
fn delegation_reimburses_payer_only_above_room_rent() {
    let rent = Rent::default();
    let mut data = vec![0; 8 + Room::INIT_SPACE];
    let minimum = rent.minimum_balance(data.len());
    let mut balance = minimum + HOST_SHARE - 1;
    let mut wallet = 50;
    let room_key = Pubkey::new_unique();
    let payer_key = Pubkey::new_unique();
    let room = AccountInfo::new(&room_key, false, true, &mut balance, &mut data, &ID, false);
    let system = System::id();
    let payer = AccountInfo::new(&payer_key, true, true, &mut wallet, &mut [], &system, false);
    assert!(per::reimburse(&room, &payer, &rent, |_, _| panic!("unexpected CPI")).is_err());
    assert_eq!(
        (room.lamports(), payer.lamports()),
        (minimum + HOST_SHARE - 1, 50)
    );
    room.add_lamports(1).unwrap();
    per::reimburse(&room, &payer, &rent, |_, _| Ok(())).unwrap();
    assert_eq!(
        (room.lamports(), payer.lamports()),
        (minimum, 50 + HOST_SHARE)
    );
}

#[test]
fn first_cpi_syncs_both_reimbursement_balances_and_propagates_failure() {
    let rent = Rent::default();
    let reserve = rent.minimum_balance(0) + 1_000_123;
    let mut balance = reserve + HOST_SHARE;
    let mut wallet = 50;
    let room_key = Pubkey::new_unique();
    let payer_key = Pubkey::new_unique();
    let system = System::id();
    let room = AccountInfo::new(&room_key, false, true, &mut balance, &mut [], &ID, false);
    let payer = AccountInfo::new(&payer_key, true, true, &mut wallet, &mut [], &system, false);
    let mut called = false;
    let result = per::reimburse(&room, &payer, &rent, |ix, accounts| {
        called = true;
        assert_eq!(
            ix,
            &anchor_lang::solana_program::system_instruction::transfer(&payer_key, &room_key, 0)
        );
        assert_eq!(accounts.len(), 2);
        assert_eq!(accounts[0].key(), payer_key);
        assert_eq!(accounts[1].key(), room_key);
        assert_eq!(accounts[0].lamports(), 50 + HOST_SHARE);
        assert_eq!(accounts[1].lamports(), reserve);
        Err(ProgramError::Custom(123))
    });
    assert!(called);
    assert_eq!(result.unwrap_err(), ProgramError::Custom(123).into());
}

#[test]
fn joined_timeout_returns_unused_host_share_when_room_closes() {
    let a = Pubkey::new_unique();
    let key = Pubkey::new_unique();
    let mut data = Vec::new();
    Room {
        a,
        phase: JOINED,
        ..Room::default()
    }
    .try_serialize(&mut data)
    .unwrap();
    let rent = Rent::default().minimum_balance(data.len());
    let mut balance = rent + funds::room_top_up(123);
    let mut wallet = 0;
    let mut owner = ID;
    let system = System::id();
    let info = AccountInfo::new(
        &key,
        false,
        true,
        &mut balance,
        &mut data,
        &mut owner,
        false,
    );
    let host = AccountInfo::new(&a, true, true, &mut wallet, &mut [], &system, false);
    let mut room = Account::<Room>::try_from(&info).unwrap();
    assert!(room.expire(119).is_err());
    room.expire(120).unwrap();
    assert_eq!(room.game.result, engine::INVALID);
    assert_eq!(room.a, host.key());
    // Native fixtures lack the runtime length prefix required by AccountInfo::resize.
    *info.try_borrow_mut_data().unwrap() = &mut [];
    room.close(host.clone()).unwrap();
    assert_eq!(host.lamports(), rent + 1_000_123 + HOST_SHARE);
    assert_eq!(info.lamports(), 0);
}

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
fn the_match_starts_once_both_players_are_ready() {
    let mut room = Room {
        a: Pubkey::new_unique(),
        b: Pubkey::new_unique(),
        session_a: Pubkey::new_unique(),
        session_b: Pubkey::new_unique(),
        phase: DELEGATED,
        ..Room::default()
    };
    assert!(!room.mark_ready(room.session_b));
    assert!(!room.mark_ready(room.session_b));
    assert_eq!(room.ready, 2);
    assert!(room.mark_ready(room.session_a));
    assert_eq!(room.ready, 3);
    let mut host_first = Room { ready: 0, ..room };
    assert!(!host_first.mark_ready(host_first.a));
    assert!(host_first.mark_ready(host_first.b));
}

#[test]
fn a_player_who_never_presses_ready_loses_to_the_one_who_did() {
    for (ready, result) in [(1, engine::A), (2, engine::B), (0, engine::INVALID), (3, engine::INVALID)] {
        let mut room = Room {
            a: Pubkey::new_unique(),
            b: Pubkey::new_unique(),
            phase: DELEGATED,
            ready,
            ..Room::default()
        };
        room.close_unstarted();
        assert_eq!((room.phase, room.game.phase, room.game.result), (engine::DONE, engine::DONE, result));
        let reason = if result == engine::INVALID { engine::TIMEOUT } else { 0 };
        assert_eq!(room.game.invalid_reason, reason);
    }
}

#[test]
fn get_ready_discriminator_matches_the_client() {
    use anchor_lang::Discriminator;
    assert_eq!(instruction::GetReady::DISCRIMINATOR, [1, 199, 37, 96, 77, 105, 46, 215]);
}

const FAUCET: [u8; 8] = [0, 98, 59, 30, 144, 142, 113, 12];
const INIT_TEST_MINTS: [u8; 8] = [98, 134, 132, 253, 65, 197, 247, 16];

#[cfg(not(feature = "mainnet"))]
#[test]
fn test_mints_and_faucet_are_devnet_only() {
    use anchor_lang::Discriminator;
    assert_eq!(instruction::Faucet::DISCRIMINATOR, FAUCET);
    assert_eq!(instruction::InitTestMints::DISCRIMINATOR, INIT_TEST_MINTS);
    assert!(drip::amount(2).is_err());
    assert!(drip::amount(255).is_err());
    drip::enabled().unwrap();
    assert_eq!(drip::amount(0).unwrap(), 10_000_000 * 100_000);
    assert_eq!(drip::amount(1).unwrap(), 10_000 * 1_000_000);
}

#[cfg(feature = "mainnet")]
#[test]
fn mainnet_program_has_no_faucet_instructions() {
    let missing = anchor_lang::error::ErrorCode::InstructionFallbackNotFound as u32;
    for discriminator in [FAUCET, INIT_TEST_MINTS] {
        let data = [&discriminator[..], &[0]].concat();
        let error = entry(&crate::ID, &[], &data).unwrap_err();
        assert_eq!(error, ProgramError::Custom(missing));
    }
}

#[cfg(not(feature = "mainnet"))]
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
    // The selection closes and the opening grace runs out without a price.
    game.tick(
        &mut choices,
        17 + engine::SELECT_SLOTS,
        12 + engine::SELECT_SECONDS + engine::OPEN_GRACE_SECONDS,
        None,
    );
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
    let [lo, hi] = ordered(Pubkey::new_unique(), Pubkey::new_unique());
    let mut l = League::default();
    let mut p = Pair { counted: false };
    let mut r = Room {
        mint_a: hi,
        mint_b: lo,
        ..Default::default()
    };
    for result in [engine::DRAW, engine::INVALID] {
        r.game.result = result;
        assert_eq!(l.record(&mut p, &r).unwrap(), None);
    }
    r.game.result = engine::A;
    assert_eq!(l.record(&mut p, &r).unwrap(), Some(1));
    assert_eq!(l.record(&mut p, &r).unwrap(), None);
    r.mint_a = lo;
    r.mint_b = hi;
    r.game.result = engine::B;
    assert_eq!(l.record(&mut Pair { counted: false }, &r).unwrap(), Some(1));
    assert_eq!(l.wins, [0, 2]);
    assert_eq!(l.share([0, 1], [100, 200]).unwrap(), [50, 100]);
    assert_eq!(l.record(&mut Pair { counted: false }, &r).unwrap(), None);
    assert_eq!(l.share([0, 1], [999, 999]).unwrap(), [50, 100]);
    assert_eq!(l.wins, [0, 2]);
}

#[test]
fn claim_boundary_and_sizes() {
    let (period, delay) = if cfg!(feature = "mainnet") {
        (604800, 3600)
    } else {
        (900, 60)
    };
    let mut r = Room {
        created_at: 2 * period - 1,
        ..Default::default()
    };
    assert_eq!(r.week(), 1);
    r.created_at += 1;
    assert_eq!(r.week(), 2);
    assert!(!claimable(1, 2 * period + delay - 1));
    assert!(claimable(1, 2 * period + delay));
    assert!(!claimable(i64::MAX, 0));
    assert_eq!(
        [League::INIT_SPACE, Player::INIT_SPACE, Pair::INIT_SPACE],
        [33, 8, 1]
    );
    assert_eq!([Room::INIT_SPACE + 8, Choice::INIT_SPACE + 8], [1110, 44]);
}

#[test]
fn payout_orders_and_rounding() {
    assert!(League::default().share([0, 0], [10, 10]).is_err());
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        for (wins, players, expected) in [
            ([3, 2], [[2, 1], [1, 0], [0, 1]], [[67, 6], [33, 3], [0, 0]]),
            (
                [2, 2],
                [[1, 1], [1, 0], [0, 1]],
                [[50, 5], [25, 2], [25, 2]],
            ),
            ([2, 3], [[1, 2], [0, 1], [1, 0]], [[67, 6], [33, 3], [0, 0]]),
        ] {
            let mut l = League {
                wins,
                ..Default::default()
            };
            let mut remaining = [101u64, 10];
            for i in order {
                let pay = l.share(players[i], remaining).unwrap();
                assert_eq!(pay, expected[i]);
                for m in 0..2 {
                    remaining[m] = remaining[m].checked_sub(pay[m]).unwrap();
                }
            }
        }
    }
    let mut l = League {
        wins: [u32::MAX as u64; 2],
        ..Default::default()
    };
    assert_eq!(
        l.share([u32::MAX; 2], [u64::MAX; 2]).unwrap(),
        [u64::MAX; 2]
    );
}

#[test]
fn vault_donations_cannot_block_closure_or_change_the_fee() {
    assert_eq!(distribution(103, 100, true).unwrap(), (3, 97, 3));
    assert_eq!(distribution(103, 100, false).unwrap(), (103, 0, 0));
    assert!(distribution(99, 100, false).is_err());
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

#[test]
fn player_keeps_both_coins_and_only_the_decisive_winner_gets_credit() {
    let [lo, hi] = ordered(Pubkey::new_unique(), Pubkey::new_unique());
    let mut r = Room {
        a: Pubkey::new_unique(),
        b: Pubkey::new_unique(),
        mint_a: lo,
        mint_b: hi,
        ..Default::default()
    };
    let mut league = League::default();
    let mut player = Player::default();
    let winner = r.a;
    for outcome in [engine::A, engine::B] {
        r.game.result = outcome;
        assert_eq!(r.winner(), winner);
        let mut pair = Pair { counted: false };
        let i = league.record(&mut pair, &r).unwrap().unwrap();
        player.credit(i).unwrap();
        assert!(league.record(&mut pair, &r).unwrap().is_none());
        r.a = Pubkey::new_unique();
        r.b = winner;
    }
    assert_eq!(player.wins, [1, 1]);
    assert_eq!(league.share(player.wins, [301, 99]).unwrap(), [301, 99]);
    player.wins[0] = u32::MAX;
    assert!(player.credit(0).is_err());
    let mut data = vec![];
    player.try_serialize(&mut data).unwrap();
    assert_eq!(data.len(), 16);
    assert_eq!(
        Player::try_deserialize(&mut &data[..]).unwrap().wins,
        [u32::MAX, 1]
    );
}

#[cfg(not(feature = "mainnet"))]
#[test]
fn live_test_pools_cannot_be_claimed_by_an_unrelated_league() {
    let [a, b] =
        [0u8, 1].map(|i| Pubkey::find_program_address(&[b"test_mint", &[i]], &crate::ID).0);
    let third = Pubkey::new_unique();
    assert!(valid_pair(a, b) && valid_pair(b, a));
    for mint in [a, b] {
        assert!(!valid_pair(mint, third));
        assert!(!valid_pair(third, mint));
    }
    assert!(valid_pair(third, Pubkey::new_unique()));
}
