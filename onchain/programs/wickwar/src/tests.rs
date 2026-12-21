use super::*;

#[test]
fn host_funds_half_of_one_session_in_addition_to_crank_costs() {
    assert_eq!(HOST_SHARE * 2, 3_000_000);
    let (metas, data) = scheduled_tick(
        Pubkey::new_unique(),
        Pubkey::default(),
        coins::feeds([0, 1]),
    );
    let bytes = crank_account_size(region_len_for(metas.len(), data.len()));
    // Keep the offline e2e funding check in sync with Hydra and the SDK.
    assert_eq!(
        funds::room_top_up(ephemeral_rent(bytes as u32)),
        1_023_008 + 19_072 + HOST_SHARE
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
    assert_eq!(host.lamports(), rent + 1_000_123 + 19_072 + HOST_SHARE);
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
fn start_requires_both_ready_bits_before_either_player_can_start() {
    let mut room = Room {
        a: Pubkey::new_unique(),
        b: Pubkey::new_unique(),
        phase: DELEGATED,
        ..Room::default()
    };
    for ready in [0, 1, 2, 3] {
        for payer in [room.a, room.b] {
            room.ready = ready;
            assert_eq!(check_start(&room, payer, 1).is_ok(), ready == 3);
            assert_eq!(room.ready, ready);
        }
    }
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
    assert!(room.can_start(room.session_a, 1));
    assert!(room.mark_ready(room.session_a));
    assert!(room.mark_ready(room.session_b));
    let mut host_first = Room { ready: 0, ..room };
    assert!(!host_first.mark_ready(host_first.a));
    assert!(host_first.mark_ready(host_first.b));
}

#[test]
fn a_player_who_never_presses_ready_loses_to_the_one_who_did() {
    for (ready, result) in [
        (1, engine::A),
        (2, engine::B),
        (0, engine::INVALID),
        (3, engine::INVALID),
    ] {
        let mut room = Room {
            a: Pubkey::new_unique(),
            b: Pubkey::new_unique(),
            phase: DELEGATED,
            ready,
            ..Room::default()
        };
        room.close_unstarted();
        assert_eq!(
            (room.phase, room.game.phase, room.game.result),
            (engine::DONE, engine::DONE, result)
        );
        let reason = if result == engine::INVALID {
            engine::TIMEOUT
        } else {
            0
        };
        assert_eq!(room.game.invalid_reason, reason);
    }
}

#[test]
fn get_ready_discriminator_matches_the_client() {
    use anchor_lang::Discriminator;
    assert_eq!(
        instruction::GetReady::DISCRIMINATOR,
        [1, 199, 37, 96, 77, 105, 46, 215]
    );
}

const FAUCET: [u8; 8] = [0, 98, 59, 30, 144, 142, 113, 12];
const INIT_TEST_MINTS: [u8; 8] = [98, 134, 132, 253, 65, 197, 247, 16];
const INIT_TEST_MINT: [u8; 8] = [198, 133, 84, 4, 251, 120, 196, 183];

#[cfg(not(feature = "mainnet"))]
#[test]
fn test_mints_and_faucet_are_devnet_only() {
    use anchor_lang::Discriminator;
    assert_eq!(instruction::Faucet::DISCRIMINATOR, FAUCET);
    assert_eq!(instruction::InitTestMints::DISCRIMINATOR, INIT_TEST_MINTS);
    assert_eq!(instruction::InitTestMint::DISCRIMINATOR, INIT_TEST_MINT);
    assert!(drip::amount(255).is_err());
    drip::enabled().unwrap();
    let amounts = [10_000_000, 10_000, 173, 818, 301, 75_308];
    let decimals = [5, 6, 6, 9, 6, 5];
    for (i, (&amount, &decimal)) in amounts.iter().zip(&decimals).enumerate() {
        let (mint, _) = Pubkey::find_program_address(&[b"test_mint", &[i as u8]], &crate::ID);
        assert_eq!(coins::COINS[i].mint(), mint);
        assert_eq!(coins::test_decimals(i as u8).unwrap(), decimal);
        assert_eq!(
            drip::amount(i as u8).unwrap(),
            amount * 10u64.pow(decimal.into())
        );
    }
}

#[cfg(feature = "mainnet")]
#[test]
fn mainnet_program_has_no_faucet_instructions() {
    let missing = anchor_lang::error::ErrorCode::InstructionFallbackNotFound as u32;
    for discriminator in [FAUCET, INIT_TEST_MINTS, INIT_TEST_MINT] {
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

#[cfg(not(feature = "mainnet"))]
#[test]
fn an_existing_test_mint_can_be_initialized_again_without_resetting_it() {
    use anchor_lang::solana_program::{program_option::COption, program_pack::Pack};
    use anchor_spl::token::spl_token::state::Mint;

    let key = coins::COINS[3].mint();
    let mut data = [0; Mint::LEN];
    assert!(!drip::initialized(&data, key, 9).unwrap());

    let mint = Mint {
        mint_authority: COption::Some(key),
        supply: 2_000_000,
        decimals: 9,
        is_initialized: true,
        freeze_authority: COption::None,
    };
    Mint::pack(mint, &mut data).unwrap();
    assert!(drip::initialized(&data, key, 9).unwrap());
    assert_eq!(Mint::unpack(&data).unwrap().supply, 2_000_000);
    assert!(drip::initialized(&data, key, 6).is_err());
    assert!(drip::initialized(&data, Pubkey::new_unique(), 9).is_err());
}

#[test]
fn room_mint_pairs() {
    let mints = coins::COINS.map(|coin| coin.mint());
    let other = Pubkey::new_unique();
    let another = Pubkey::new_unique();
    for (i, mint) in mints.into_iter().enumerate() {
        assert!(!funds::valid_pair(mint, mint));
        assert!(!funds::valid_pair(mint, other));
        assert!(!funds::valid_pair(other, mint));
        for (j, &guest) in mints.iter().enumerate().skip(i + 1) {
            assert!(funds::valid_pair(mint, guest));
            assert!(funds::valid_pair(guest, mint));
            assert_eq!(coins::pair_for(mint, guest), Some([i, j]));
            assert_eq!(coins::pair_for(guest, mint), Some([i, j]));
        }
    }
    assert!(!funds::valid_pair(other, other));
    assert_eq!(
        funds::valid_pair(other, another),
        !cfg!(feature = "mainnet")
    );
}

#[test]
fn quick_room_honors_the_approved_stake_for_each_guest() {
    let [bonk, pengu, wif, popcat, _, mew] = coins::COINS.map(|coin| coin.mint());
    let mut room = Room {
        mint_a: bonk,
        mint_b: pengu,
        stake: [500_000_000, 3_000_000],
        phase: WAITING,
        ..Default::default()
    };
    room.stake[1] -= 1;
    assert!(room.join_stake(pengu).is_err());
    room.stake[1] += 1;
    assert_eq!(room.join_stake(pengu).unwrap(), 3_000_000);
    assert!(room.join_stake(wif).is_err());
    assert!(room.join_stake(Pubkey::new_unique()).is_err());
    assert!(room.set_quick_stakes([5, 0, 1, 0, 0, 0]).is_err());
    assert!(room.set_quick_stakes([0, 7, 1, 0, 0, 0]).is_err());
    room.set_quick_stakes([500_000_000, 3_000_000, u64::MAX, 400_000_000, 0, 0])
        .unwrap();
    assert_eq!(room.join_stake(pengu).unwrap(), 3_000_000);
    assert_eq!(room.join_stake(wif).unwrap(), u64::MAX);
    assert!(room.join_stake(bonk).is_err());
    assert!(room.join_stake(mew).is_err());
    assert!(room.join_stake(Pubkey::new_unique()).is_err());
    room.record_join(popcat, 9);
    assert_eq!((room.mint_b, room.stake[1]), (popcat, 9));
    assert_eq!(room.game.open, [[0, 0]; 4]);
}

#[test]
fn quick_room_wire_format_matches_the_client() {
    use anchor_lang::{InstructionData, ToAccountMetas};

    let args = instruction::CreateQuick {
        stakes: [9, 81, 172, 0, 301, u64::MAX],
        session: Pubkey::new_unique(),
    };
    let data = args.data();
    assert_eq!(&data[..8], &[197, 209, 180, 167, 186, 147, 18, 28]);
    for (bytes, stake) in data[8..56].chunks_exact(8).zip(args.stakes) {
        assert_eq!(bytes, &stake.to_le_bytes());
    }
    assert_eq!(&data[56..], args.session.as_ref());
    let [a, room, mint_a, mint_b, source_a, vault_a, token_program, system_program] =
        core::array::from_fn(|_| Pubkey::new_unique());
    let standard = accounts::CreateRoom {
        a,
        room,
        mint_a,
        mint_b,
        source_a,
        vault_a,
        token_program,
        system_program,
    };
    let quick = accounts::CreateQuick {
        a,
        room,
        mint_a,
        mint_b,
        source_a,
        vault_a,
        token_program,
        system_program,
    };
    assert_eq!(
        quick.to_account_metas(None),
        standard.to_account_metas(None)
    );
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
    assert_eq!(restored.lock_time, game.last_time);
    let mut room = Room::default();
    room.invalidate(engine::TIMEOUT);
    assert_eq!(room.game.invalid_reason, 7);
    assert!(Room::INIT_SPACE < 2048);
}
#[test]
fn tick_layout() {
    let (m, d) = scheduled_tick(
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        coins::feeds([0, 1]),
    );
    assert_eq!(m.len(), 15);
    assert_eq!(d, crate::instruction::Tick::DISCRIMINATOR);
}
#[test]
fn unstarted_win_preserves_the_pair_for_a_played_match() {
    let mut r = Room {
        ready: 1,
        ..Room::default()
    };
    r.close_unstarted();
    assert_eq!(r.game.result, engine::A);
    let mut pair = Pair { counted: false };
    let mut league = League::default();
    assert_eq!(league.record(&mut pair, &r).unwrap(), None);
    assert!(!pair.counted);
    assert_eq!(league.wins, [0, 0]);
}

#[test]
fn minimums_apply_to_creation_quick_alternatives_and_join() {
    let [a, b, _, _, _, _] = coins::COINS.map(|c| c.mint());
    let mut room = Room {
        mint_a: a,
        mint_b: b,
        stake: [500_000_000, 3_000_000],
        ..Room::default()
    };
    assert!(coins::check_stakes(a, b, [499_999_999, 3_000_000]).is_err());
    assert!(coins::check_stakes(b, a, [3_000_000, 500_000_000]).is_ok());
    assert!(coins::check_stakes(a, b, [room.stake[0], 2_999_999]).is_err());
    assert!(room
        .set_quick_stakes([500_000_000, 3_000_000, 99_999, 0, 0, 0])
        .is_err());
    assert!(room
        .set_quick_stakes([500_000_000, 3_000_000, 100_000, 0, 0, 0])
        .is_ok());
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
    r.game.count[0] = 1;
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
fn new_duel_pair_has_its_own_league_player_and_pools() {
    let [bonk, pengu, wif, popcat, _, _] = coins::COINS.map(|coin| coin.mint());
    let player = Pubkey::new_unique();
    let mut room = Room {
        a: player,
        mint_a: wif,
        mint_b: popcat,
        ..Room::default()
    };
    room.game.count[0] = 1;
    room.game.result = engine::A;
    let week = room.week().to_le_bytes();
    let address = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &crate::ID).0;
    let league = |[lo, hi]: [Pubkey; 2]| address(&[b"league", &week, lo.as_ref(), hi.as_ref()]);
    let record = |[lo, hi]: [Pubkey; 2]| {
        address(&[b"player", &week, lo.as_ref(), hi.as_ref(), player.as_ref()])
    };
    let pool = |a: Pubkey, b: Pubkey, mint: Pubkey| {
        address(&[
            b"pool",
            &week,
            pool_pair_seed(&a, &b, 0),
            pool_pair_seed(&a, &b, 1),
            mint.as_ref(),
        ])
    };
    let legacy = ordered(bonk, pengu);
    let new_pair = room.coins();
    let mut leagues = std::collections::HashMap::from([
        (league(legacy), League::default()),
        (league(new_pair), League::default()),
    ]);
    let win_index = leagues
        .get_mut(&league(room.coins()))
        .unwrap()
        .record(&mut Pair { counted: false }, &room)
        .unwrap()
        .unwrap();
    assert_eq!(leagues[&league(new_pair)].wins[win_index], 1);
    assert_eq!(leagues[&league(legacy)].wins, [0, 0]);
    assert_ne!(record(new_pair), record(legacy));
    assert_eq!(
        pool(bonk, pengu, bonk),
        address(&[b"pool", &week, bonk.as_ref()])
    );
    assert_ne!(pool(bonk, wif, bonk), pool(bonk, pengu, bonk));
    assert_ne!(pool(bonk, wif, wif), pool(wif, popcat, wif));
    assert_eq!(pool(wif, popcat, wif), pool(popcat, wif, wif));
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
    assert_eq!([Room::INIT_SPACE + 8, Choice::INIT_SPACE + 8], [1134, 44]);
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
    for (id, coin) in ["9", "97", "10", "130", "182", "137"]
        .into_iter()
        .zip(coins::COINS)
    {
        let (derived, _) = Pubkey::find_program_address(
            &[b"price_feed", b"pyth-lazer", id.as_bytes()],
            &oracle::ORACLE_PROGRAM_ID,
        );
        assert_eq!(derived, coin.feed);
    }
}

#[test]
fn wrong_feed_cannot_advance_the_tick_and_fresh_prices_follow_coin_order() {
    let [wif_feed, popcat_feed] = coins::feeds([2, 3]);
    let [bonk_feed, _] = coins::feeds([0, 1]);
    let mint_a = coins::COINS[3].mint();
    let mint_b = coins::COINS[2].mint();
    let mut room = Room {
        mint_a,
        mint_b,
        phase: engine::SELECT,
        game: engine::Game::start(0, 0).into(),
        ..Default::default()
    };
    let mut seats = [engine::ChoiceState::default(); 2];
    let before = seats;
    let now = Clock {
        slot: engine::SELECT_SLOTS,
        unix_timestamp: engine::SELECT_SECONDS,
        ..Clock::default()
    };
    let mut balances = [0; 3];
    let [wif_balance, popcat_balance, bonk_balance] = &mut balances;
    let mut wif_data = oracle::test_feed_data(wif_feed, 125, now.unix_timestamp);
    let mut popcat_data = oracle::test_feed_data(popcat_feed, 25, now.unix_timestamp);
    let mut bonk_data = oracle::test_feed_data(bonk_feed, 5, now.unix_timestamp);
    let feed = |key, balance, data| {
        AccountInfo::new(
            key,
            false,
            false,
            balance,
            data,
            &oracle::ORACLE_PROGRAM_ID,
            false,
        )
    };
    let wif = feed(&wif_feed, wif_balance, &mut wif_data);
    let popcat = feed(&popcat_feed, popcat_balance, &mut popcat_data);
    let bonk = feed(&bonk_feed, bonk_balance, &mut bonk_data);

    for feeds in [[&bonk, &popcat], [&popcat, &wif]] {
        assert!(advance_tick(&mut room, &mut seats, &now, feeds).is_err());
        assert_eq!((room.phase, room.game.tick_count), (engine::SELECT, 0));
        assert_eq!(seats, before);
    }
    assert!(advance_tick(&mut room, &mut seats, &now, [&wif, &popcat]).unwrap());
    assert_eq!(room.phase, engine::OPENING);
    assert_eq!(room.game.lock_time, now.unix_timestamp);
    let next = Clock {
        slot: now.slot + 1,
        unix_timestamp: now.unix_timestamp + 1,
        ..Clock::default()
    };
    wif.try_borrow_mut_data()
        .unwrap()
        .copy_from_slice(&oracle::test_feed_data(wif_feed, 125, next.unix_timestamp));
    popcat
        .try_borrow_mut_data()
        .unwrap()
        .copy_from_slice(&oracle::test_feed_data(
            popcat_feed,
            25,
            next.unix_timestamp,
        ));
    assert!(advance_tick(&mut room, &mut seats, &next, [&wif, &popcat]).unwrap());
    assert_eq!(room.phase, engine::CANDLE);
    assert_eq!(room.game.open[0], [1_250_000, 250_000]);
    assert_eq!(
        engine::Game::from(&room.game).last_published,
        [next.unix_timestamp; 2]
    );
}

#[test]
fn choices_depend_on_the_match_crank() {
    let room = Pubkey::new_unique();
    let crank = Pubkey::new_unique();
    for seat in [0, 1] {
        let pick = per::choice_address(room, crank, seat);
        assert_ne!(pick.0, per::choice_address(room, Pubkey::default(), seat).0);
        assert_eq!(
            pick,
            Pubkey::find_program_address(
                &[b"choice", room.as_ref(), crank.as_ref(), &[seat]],
                &crate::ID,
            )
        );
    }
}

#[test]
fn different_start_seeds_rotate_crank_and_both_choices() {
    let room = Pubkey::new_unique();
    let [first, second] = [[1; 32], [2; 32]].map(|seed| {
        let (crank, _) = find_ephemeral_crank_pda(&room.to_bytes(), &seed);
        Pubkey::new_from_array(crank.to_bytes())
    });
    assert_ne!(first, second);
    for seat in [0, 1] {
        assert_ne!(
            per::choice_address(room, first, seat).0,
            per::choice_address(room, second, seat).0
        );
    }
}

#[test]
fn hydra_schedule_matches_anchor_metas() {
    use anchor_lang::ToAccountMetas;
    let room = Pubkey::new_unique();
    let crank = Pubkey::new_unique();
    let [feed_a, feed_b] = coins::feeds([2, 3]);
    let (m, _) = scheduled_tick(room, crank, [feed_a, feed_b]);
    let choice = |n: u8| {
        Pubkey::find_program_address(
            &[b"choice", room.as_ref(), crank.as_ref(), &[n]],
            &crate::ID,
        )
        .0
    };
    let expected = crate::accounts::Tick {
        room,
        choice_a: choice(0),
        choice_b: choice(1),
        instructions_sysvar: Instructions::id(),
        feed_a,
        feed_b,
        crank,
        vault: EPHEMERAL_VAULT_ID,
        magic_program: MAGIC_PROGRAM_ID,
        hydra_program: hydra_api::ephemeral::ID,
        magic_context: MAGIC_CONTEXT_ID,
        magic_fee_vault: FEE_VAULT,
        permission_a: per::permission_address(choice(0)),
        permission_b: per::permission_address(choice(1)),
        permission_program: per::ACL_ID,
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
    r.game.count[0] = 1;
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

#[test]
fn delegation_has_only_the_room_and_its_support_accounts() {
    let [payer, room, buffer_room, delegation_record_room, delegation_metadata_room, owner_program, delegation_program, system_program] =
        core::array::from_fn(|_| Pubkey::new_unique());
    let metas = accounts::DelegateMatch {
        payer,
        room,
        buffer_room,
        delegation_record_room,
        delegation_metadata_room,
        owner_program,
        delegation_program,
        system_program,
    }
    .to_account_metas(None);
    assert_eq!(metas.len(), 8);
    assert_eq!(metas[1].pubkey, room);
}

#[test]
fn ephemeral_choices_round_trip_with_empty_engine_state() {
    for seat in 0..=1 {
        let player = Pubkey::new_unique();
        let mut bytes = vec![0; 8 + Choice::INIT_SPACE];
        Choice::new(player, seat)
            .try_serialize(&mut &mut bytes[..])
            .unwrap();
        let choice = Choice::try_deserialize(&mut &bytes[..]).unwrap();
        assert_eq!((choice.player, choice.seat), (player, seat));
        assert_eq!(choice.load(), engine::ChoiceState::default());
    }
}

#[test]
fn unstarted_finish_needs_no_writable_ephemeral_accounts() {
    let key = Pubkey::new_unique;
    let metas = accounts::Finish {
        payer: key(),
        room: key(),
        choice_a: key(),
        choice_b: key(),
        crank: key(),
        vault: key(),
        magic_program: key(),
        hydra_program: key(),
        magic_context: key(),
        magic_fee_vault: key(),
        permission_a: key(),
        permission_b: key(),
        permission_program: key(),
    }
    .to_account_metas(None);
    for index in [2, 3, 4, 10, 11] {
        assert!(!metas[index].is_writable);
    }
}
