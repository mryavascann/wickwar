use super::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

#[cfg(test)]
#[test]
fn rent_can_return_to_reassigned_wallets() {
    // Keep both Settle fields compatible with arbitrary wallet programs.
    let _: fn(&Settle<'static>) -> [UncheckedAccount<'static>; 2] = |s| [s.a.clone(), s.b.clone()];
    let key = Pubkey::new_unique();
    let wallet_program = Pubkey::new_unique();
    let mut balance = 7;
    let info = AccountInfo::new(
        &key,
        false,
        true,
        &mut balance,
        &mut [],
        &wallet_program,
        false,
    );
    assert!(SystemAccount::try_from(&info).is_err());
    let destination = UncheckedAccount::try_from(&info);
    let room_key = Pubkey::new_unique();
    let mut data = Vec::new();
    Room {
        a: key,
        ..Default::default()
    }
    .try_serialize(&mut data)
    .unwrap();
    let mut rent = 123;
    let mut owner = ID;
    let source = AccountInfo::new(
        &room_key, false, true, &mut rent, &mut data, &mut owner, false,
    );
    let room = Account::<Room>::try_from(&source).unwrap();
    assert_eq!(destination.key(), room.a);
    // Native AccountInfo fixtures have no resize prefix.
    *source.try_borrow_mut_data().unwrap() = &mut [];
    room.close(destination.to_account_info()).unwrap();
    assert_eq!(destination.lamports(), 130);
}

#[cfg(test)]
#[test]
fn settlement_accepts_a_fresh_destination_instead_of_a_reassigned_ata() {
    use anchor_lang::solana_program::program_option::COption;
    use token::spl_token::state::Account as SplAccount;

    let owner = Pubkey::new_unique();
    let mint = Pubkey::new_unique();
    let other = Pubkey::new_unique();
    let mut account = SplAccount {
        owner: other,
        mint,
        ..Default::default()
    };
    assert!(!safe_recipient(&account, owner, mint));
    account.owner = owner;
    assert!(safe_recipient(&account, owner, mint));
    assert!(!safe_recipient(&account, owner, other));
    account.delegate = COption::Some(other);
    assert!(!safe_recipient(&account, owner, mint));
    account.delegate = COption::None;
    account.close_authority = COption::Some(other);
    assert!(!safe_recipient(&account, owner, mint));
}

#[cfg(test)]
#[test]
fn settle_once_pays_to_a_non_associated_account() {
    // Native builds cannot invoke SPL. Exercise the settlement handler and
    // its recipient constraint separately, with real SPL account layouts.
    fn info(
        key: Pubkey,
        owner: Pubkey,
        data: Vec<u8>,
        executable: bool,
    ) -> &'static AccountInfo<'static> {
        Box::leak(Box::new(AccountInfo::new(
            Box::leak(Box::new(key)),
            true,
            true,
            Box::leak(Box::new(1_000_000)),
            data.leak(),
            Box::leak(Box::new(owner)),
            executable,
        )))
    }
    fn state<T: AccountSerialize + AccountDeserialize + Clone + Owner>(
        value: T,
    ) -> Account<'static, T> {
        let mut data = Vec::new();
        value.try_serialize(&mut data).unwrap();
        Account::try_from(info(Pubkey::new_unique(), ID, data, false)).unwrap()
    }
    let mint = |key| {
        let mut data = vec![0; 82];
        data[45] = 1;
        Box::new(Account::<Mint>::try_from(info(key, token::ID, data, false)).unwrap())
    };
    let tokens = |key, owner: Pubkey, mint: Pubkey, amount: u64| {
        let mut data = vec![0; 165];
        data[..32].copy_from_slice(mint.as_ref());
        data[32..64].copy_from_slice(owner.as_ref());
        data[64..72].copy_from_slice(&amount.to_le_bytes());
        data[108] = 1;
        Box::new(Account::<TokenAccount>::try_from(info(key, token::ID, data, false)).unwrap())
    };
    let wallet = |key| UncheckedAccount::try_from(info(key, System::id(), vec![], false));
    let new = Pubkey::new_unique;
    let (a, b, x, y) = (new(), new(), new(), new());
    let mut room = state(Room {
        a,
        b,
        mint_a: x,
        mint_b: y,
        stake: [500_000_000, 3_000_000],
        ready: 1,
        ..Room::default()
    });
    room.close_unstarted();
    let choice = |player, seat| {
        state(Choice {
            player,
            seat,
            pending: 0,
            locked: 0,
            burned: 0,
        })
    };
    let old = tokens(recipient(a, y), new(), y, 0);
    assert!(!safe_recipient(&old, a, y));
    let mut c = Settle {
        payer: Signer::try_from(info(new(), System::id(), vec![], false)).unwrap(),
        vault_a: tokens(new(), room.key(), x, room.stake[0]),
        vault_b: tokens(new(), room.key(), y, room.stake[1]),
        room: Box::new(room),
        mint_a: mint(x),
        mint_b: mint(y),
        aa: tokens(new(), a, x, 0),
        ab: tokens(new(), a, y, 0),
        ba: tokens(new(), b, x, 0),
        bb: tokens(new(), b, y, 0),
        pool_a: tokens(new(), new(), x, 0),
        pool_b: tokens(new(), new(), y, 0),
        league: state(League::default()),
        pair: state(Pair { counted: false }),
        a: wallet(a),
        b: wallet(b),
        player: wallet(new()),
        choice_a: choice(a, 0),
        choice_b: choice(b, 1),
        token_program: Program::try_from(info(token::ID, new(), vec![], true)).unwrap(),
        system_program: Program::try_from(info(System::id(), new(), vec![], true)).unwrap(),
    };
    assert_ne!(c.ab.key(), old.key());
    assert!(safe_recipient(&c.ab, a, y));
    let mut transfers = vec![];
    let mut closed = vec![];
    settle_with(
        &mut c,
        0,
        |_, from, to, amount| {
            if amount > 0 {
                transfers.push((from.key(), to.key(), amount));
            }
            Ok(())
        },
        |_, vault, owner| {
            closed.push((vault.key(), owner.key()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(
        transfers,
        vec![
            (c.vault_a.key(), c.aa.key(), 500_000_000),
            (c.vault_b.key(), c.ab.key(), 2_910_000),
            (c.vault_b.key(), c.pool_b.key(), 90_000)
        ]
    );
    assert_eq!(closed, vec![(c.vault_a.key(), a), (c.vault_b.key(), b)]);
    assert!(c.room.settled);
    assert!(!c.pair.counted);
    assert!(settle_once(&mut c, 0, 0).is_err());
}

// Both instructions have the same accounts, with session at different offsets.
macro_rules! create_accounts {
    ($name:ident, $stakes:ident: $ty:ty) => {
        #[derive(Accounts)]
        #[instruction($stakes: $ty, session: Pubkey)]
        pub struct $name<'info> {
            #[account(mut)]
            pub a: Signer<'info>,
            #[account(init,payer=a,space=8+Room::INIT_SPACE,seeds=[b"room",a.key().as_ref(),session.as_ref()],bump)]
            pub room: Box<Account<'info, Room>>,
            pub mint_a: Box<Account<'info, Mint>>,
            pub mint_b: Box<Account<'info, Mint>>,
            #[account(mut,constraint=source_a.owner==a.key(),constraint=source_a.mint==mint_a.key())]
            pub source_a: Box<Account<'info, TokenAccount>>,
            #[account(init,payer=a,token::mint=mint_a,token::authority=room,seeds=[b"vault",room.key().as_ref(),&[0]],bump)]
            pub vault_a: Box<Account<'info, TokenAccount>>,
            #[account(init,payer=a,space=8+Choice::INIT_SPACE,seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
            pub choice_a: Account<'info, Choice>,
            pub token_program: Program<'info, Token>,
            pub system_program: Program<'info, System>,
        }

        impl<'info> $name<'info> {
            fn fund(&mut self, stake: [u64; 2], session: Pubkey) -> Result<()> {
                fund_room(
                    RoomFunding {
                        a: &self.a,
                        room: &mut self.room,
                        mint_a: &self.mint_a,
                        mint_b: &self.mint_b,
                        source_a: &self.source_a,
                        vault_a: &self.vault_a,
                        choice_a: &mut self.choice_a,
                        token_program: &self.token_program,
                        system_program: &self.system_program,
                    },
                    stake,
                    session,
                )
            }
        }
    };
}

create_accounts!(CreateRoom, stake: [u64; 2]);
create_accounts!(CreateQuick, stakes: [u64; 6]);

struct RoomFunding<'a, 'info> {
    a: &'a Signer<'info>,
    room: &'a mut Account<'info, Room>,
    mint_a: &'a Account<'info, Mint>,
    mint_b: &'a Account<'info, Mint>,
    source_a: &'a Account<'info, TokenAccount>,
    vault_a: &'a Account<'info, TokenAccount>,
    choice_a: &'a mut Account<'info, Choice>,
    token_program: &'a Program<'info, Token>,
    system_program: &'a Program<'info, System>,
}

#[derive(Accounts)]
pub struct JoinRoom<'info> {
    #[account(mut)]
    pub b: Signer<'info>,
    #[account(mut)]
    pub room: Box<Account<'info, Room>>,
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(mut,constraint=source_b.owner==b.key(),constraint=source_b.mint==mint_b.key())]
    pub source_b: Box<Account<'info, TokenAccount>>,
    #[account(init,payer=b,token::mint=mint_b,token::authority=room,seeds=[b"vault",room.key().as_ref(),&[1]],bump)]
    pub vault_b: Box<Account<'info, TokenAccount>>,
    #[account(init,payer=b,space=8+Choice::INIT_SPACE,seeds=[b"choice",room.key().as_ref(),&[1]],bump)]
    pub choice_b: Account<'info, Choice>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}
#[derive(Accounts)]
pub struct CancelRoom<'info> {
    #[account(mut)]
    pub a: Signer<'info>,
    #[account(mut,close=a,has_one=a,seeds=[b"room",a.key().as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(mut,seeds=[b"vault",room.key().as_ref(),&[0]],bump)]
    pub vault_a: Box<Account<'info, TokenAccount>>,

    #[account(mut,constraint=source_a.owner==a.key(),constraint=source_a.mint==room.mint_a)]
    pub source_a: Box<Account<'info, TokenAccount>>,
    #[account(mut,close=a,seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
    pub choice_a: Account<'info, Choice>,
    pub token_program: Program<'info, Token>,
}
#[derive(Accounts)]
pub struct Expire<'info> {
    #[account(mut)]
    pub room: Box<Account<'info, Room>>,
}
#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut,close=a,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(mut,seeds=[b"vault",room.key().as_ref(),&[0]],bump)]
    pub vault_a: Box<Account<'info, TokenAccount>>,
    #[account(mut,seeds=[b"vault",room.key().as_ref(),&[1]],bump)]
    pub vault_b: Box<Account<'info, TokenAccount>>,
    #[account(address=room.mint_a)]
    pub mint_a: Box<Account<'info, Mint>>,
    #[account(address=room.mint_b)]
    pub mint_b: Box<Account<'info, Mint>>,

    #[account(mut, constraint = safe_recipient(&aa, room.a, room.mint_a))]
    pub aa: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = safe_recipient(&ab, room.a, room.mint_b))]
    pub ab: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = safe_recipient(&ba, room.b, room.mint_a))]
    pub ba: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = safe_recipient(&bb, room.b, room.mint_b))]
    pub bb: Box<Account<'info, TokenAccount>>,

    #[account(init_if_needed,payer=payer,token::mint=mint_a,token::authority=pool_a,seeds=[b"pool".as_ref(),&room.week().to_le_bytes(),pool_pair_seed(&room.mint_a,&room.mint_b,0),pool_pair_seed(&room.mint_a,&room.mint_b,1),mint_a.key().as_ref()],bump)]
    pub pool_a: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed,payer=payer,token::mint=mint_b,token::authority=pool_b,seeds=[b"pool".as_ref(),&room.week().to_le_bytes(),pool_pair_seed(&room.mint_a,&room.mint_b,0),pool_pair_seed(&room.mint_a,&room.mint_b,1),mint_b.key().as_ref()],bump)]
    pub pool_b: Box<Account<'info, TokenAccount>>,

    #[account(init_if_needed,payer=payer,space=8+League::INIT_SPACE,seeds=[b"league".as_ref(),&room.week().to_le_bytes(),room.coins()[0].as_ref(),room.coins()[1].as_ref()],bump)]
    pub league: Account<'info, League>,
    #[account(init_if_needed,payer=payer,space=8+Pair::INIT_SPACE,seeds=[b"pair",ordered(room.a,room.b)[0].as_ref(),ordered(room.a,room.b)[1].as_ref(),&room.day().to_le_bytes()],bump)]
    pub pair: Account<'info, Pair>,
    /// CHECK: Pinned to the host. Only receives rent from closed accounts.
    #[account(mut, address = room.a)]
    pub a: UncheckedAccount<'info>,
    /// CHECK: Pinned to the guest. Only receives rent from closed accounts.
    #[account(mut, address = room.b)]
    pub b: UncheckedAccount<'info>,
    #[account(mut,close=a,seeds=[b"choice",room.key().as_ref(),&[0]],bump)]
    pub choice_a: Account<'info, Choice>,
    #[account(mut,close=b,seeds=[b"choice",room.key().as_ref(),&[1]],bump)]
    pub choice_b: Account<'info, Choice>,
    /// CHECK: Canonical winner PDA. Ownership and data checked only on counted wins.
    #[account(mut,seeds=[b"player".as_ref(),&room.week().to_le_bytes(),room.coins()[0].as_ref(),room.coins()[1].as_ref(),room.winner().as_ref()],bump)]
    pub player: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

fn send<'i>(
    program: &Program<'i, Token>,
    from: &Account<'i, TokenAccount>,
    to: &Account<'i, TokenAccount>,
    authority: AccountInfo<'i>,
    amount: u64,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer(
        CpiContext::new_with_signer(
            program.key(),
            Transfer {
                from: from.to_account_info(),
                to: to.to_account_info(),
                authority,
            },
            seeds,
        ),
        amount,
    )
}

pub(super) fn valid_pair(a: Pubkey, b: Pubkey) -> bool {
    coins::pair_for(a, b).is_some()
}

pub(super) fn pool_pair_seed<'a>(a: &'a Pubkey, b: &'a Pubkey, slot: usize) -> &'a [u8] {
    // Empty seeds preserve the existing BONK/PENGU and disposable E2E pools.
    if coins::pair_for(*a, *b) == Some([0, 1]) {
        return &[];
    }
    [a.min(b), a.max(b)][slot].as_ref()
}

pub(super) fn room_top_up(crank_rent: u64) -> u64 {
    crank_rent + 1_000_000 + HOST_SHARE
}

pub fn create(c: &mut CreateRoom, stake: [u64; 2], session: Pubkey) -> Result<()> {
    c.fund(stake, session)
}

pub fn create_quick(c: &mut CreateQuick, stakes: [u64; 6], session: Pubkey) -> Result<()> {
    let a = coins::checked_index(c.mint_a.key())?;
    let b = coins::checked_index(c.mint_b.key())?;
    c.fund([stakes[a], stakes[b]], session)?;
    c.room.set_quick_stakes(stakes)
}

fn fund_room(c: RoomFunding, stake: [u64; 2], session: Pubkey) -> Result<()> {
    let pair = coins::pair_for(c.mint_a.key(), c.mint_b.key()).ok_or_else(|| {
        #[cfg(feature = "mainnet")]
        return error!(MeasurementError::InvalidMintPair);
        #[cfg(not(feature = "mainnet"))]
        return error!(MeasurementError::BadStake);
    })?;
    coins::check_stakes(c.mint_a.key(), c.mint_b.key(), stake)?;
    require!(
        stake.iter().all(|&n| n > 0)
            && c.mint_a.freeze_authority.is_none()
            && c.mint_b.freeze_authority.is_none(),
        MeasurementError::BadStake
    );
    require!(
        session.is_on_curve() && session != c.a.key() && session != Pubkey::default(),
        MeasurementError::BadSigner
    );
    let r = c.room;
    r.a = c.a.key();
    r.session_a = session;
    r.stake = stake;
    r.mint_a = c.mint_a.key();
    r.mint_b = c.mint_b.key();
    r.phase = WAITING;
    r.created_at = Clock::get()?.unix_timestamp;
    c.choice_a.init(r.a, 0);
    let (m, d) = scheduled_tick(r.key(), Pubkey::default(), coins::feeds(pair));
    let rent = ephemeral_rent(crank_account_size(region_len_for(m.len(), d.len())) as u32);
    anchor_lang::system_program::transfer(
        CpiContext::new(
            c.system_program.key(),
            anchor_lang::system_program::Transfer {
                from: c.a.to_account_info(),
                to: r.to_account_info(),
            },
        ),
        room_top_up(rent),
    )?;
    send(
        c.token_program,
        c.source_a,
        c.vault_a,
        c.a.to_account_info(),
        stake[0],
        &[],
    )
}
pub fn join(c: &mut JoinRoom, session: Pubkey) -> Result<()> {
    let r = &mut c.room;
    require_eq!(r.phase, WAITING);
    require!(
        c.mint_b.freeze_authority.is_none(),
        MeasurementError::BadStake
    );
    let mint_b = c.mint_b.key();
    let stake_b = r.join_stake(mint_b)?;
    let b = c.b.key();
    require!(
        session.is_on_curve()
            && ![r.a, r.session_a, b, Pubkey::default()].contains(&session)
            && ![r.a, r.session_a].contains(&b),
        MeasurementError::BadSigner
    );
    r.b = b;
    r.session_b = session;
    r.phase = JOINED;
    r.created_at = Clock::get()?.unix_timestamp;
    r.record_join(mint_b, stake_b);
    c.choice_b.init(b, 1);
    send(
        &c.token_program,
        &c.source_b,
        &c.vault_b,
        c.b.to_account_info(),
        stake_b,
        &[],
    )
}
pub fn cancel(c: &mut CancelRoom, bump: u8) -> Result<()> {
    let r = &mut c.room;
    require_eq!(r.phase, WAITING);
    r.invalidate(engine::TIMEOUT);
    r.settled = true;
    send(
        &c.token_program,
        &c.vault_a,
        &c.source_a,
        r.to_account_info(),
        c.vault_a.amount,
        &[&[b"room", r.a.as_ref(), r.session_a.as_ref(), &[bump]]],
    )?;
    close_vault(&c.token_program, &c.vault_a, c.a.to_account_info(), r, bump)
}
fn safe_recipient(account: &token::spl_token::state::Account, owner: Pubkey, mint: Pubkey) -> bool {
    account.owner == owner
        && account.mint == mint
        && account.delegate.is_none()
        && account.close_authority.is_none()
}

// Only the devnet faucet requires a canonical associated token address.
#[cfg(any(test, not(feature = "mainnet")))]
pub fn recipient(owner: Pubkey, mint: Pubkey) -> Pubkey {
    let ata = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    Pubkey::find_program_address(&[owner.as_ref(), token::ID.as_ref(), mint.as_ref()], &ata).0
}
pub fn settle_once(c: &mut Settle, bump: u8, player_bump: u8) -> Result<()> {
    let (owner, session) = (c.room.a, c.room.session_a);
    let program = c.token_program.clone();
    let seeds: &[&[&[u8]]] = &[&[b"room", owner.as_ref(), session.as_ref(), &[bump]]];

    settle_with(
        c,
        player_bump,
        |r, vault, to, amount| send(&program, vault, to, r.to_account_info(), amount, seeds),
        |r, vault, destination| {
            close_vault(&program, vault, destination.to_account_info(), r, bump)
        },
    )
}

fn settle_with<'i>(
    c: &mut Settle<'i>,
    player_bump: u8,
    mut transfer: impl FnMut(
        &Account<'i, Room>,
        &Account<'i, TokenAccount>,
        &Account<'i, TokenAccount>,
        u64,
    ) -> Result<()>,
    mut close: impl FnMut(
        &Account<'i, Room>,
        &Account<'i, TokenAccount>,
        &UncheckedAccount<'i>,
    ) -> Result<()>,
) -> Result<()> {
    let r = &mut c.room;
    require!(
        r.phase == engine::DONE && !r.settled,
        MeasurementError::BadPhase
    );
    let result = r.game.result;
    require!(
        matches!(
            result,
            engine::A | engine::B | engine::DRAW | engine::INVALID
        ),
        MeasurementError::BadPhase
    );
    r.settled = true;
    let mut fees = [0; 2];
    for (index, vault, own, other, pool, loses, destination) in [
        (
            0,
            &c.vault_a,
            &c.aa,
            &c.ba,
            &c.pool_a,
            result == engine::B,
            &c.a,
        ),
        (
            1,
            &c.vault_b,
            &c.bb,
            &c.ab,
            &c.pool_b,
            result == engine::A,
            &c.b,
        ),
    ] {
        let (refund, prize, fee) = distribution(vault.amount, r.stake[index], loses)?;
        fees[index] = fee;
        for (to, amount) in [(own, refund), (other, prize), (pool, fee)] {
            transfer(r, vault, to, amount)?;
        }
        close(r, vault, destination)?;
    }
    if let Some(index) = c.league.record(&mut c.pair, r)? {
        credit(
            &c.player,
            &c.payer,
            &c.system_program,
            r,
            index,
            player_bump,
        )?;
    }
    emit!(MatchSettled {
        room: r.key(),
        a: r.a,
        b: r.b,
        mint_a: r.mint_a,
        mint_b: r.mint_b,
        result,
        score: r.game.score,
        stake: r.stake,
        fees,
        week: r.week()
    });
    Ok(())
}

// Return unsolicited deposits to the vault owner so every vault can close.
pub fn distribution(balance: u64, stake: u64, loses: bool) -> Result<(u64, u64, u64)> {
    let extra = balance
        .checked_sub(stake)
        .ok_or(MeasurementError::BadStake)?;
    let (prize, fee) = if loses {
        engine::split(stake)
    } else {
        return Ok((balance, 0, 0));
    };
    Ok((extra, prize, fee))
}

fn close_vault<'i>(
    program: &Program<'i, Token>,
    vault: &Account<'i, TokenAccount>,
    destination: AccountInfo<'i>,
    r: &Account<'i, Room>,
    bump: u8,
) -> Result<()> {
    token::close_account(CpiContext::new_with_signer(
        program.key(),
        token::CloseAccount {
            account: vault.to_account_info(),
            destination,
            authority: r.to_account_info(),
        },
        &[&[b"room", r.a.as_ref(), r.session_a.as_ref(), &[bump]]],
    ))
}

fn credit<'i>(
    player: &UncheckedAccount<'i>,
    payer: &Signer<'i>,
    system: &Program<'i, System>,
    room: &Room,
    index: usize,
    bump: u8,
) -> Result<()> {
    use anchor_lang::system_program as sys;
    let account = player.to_account_info();
    let mut record = if account.owner == &sys::ID {
        require!(account.data_is_empty(), MeasurementError::BadPhase);
        let size = 8 + Player::INIT_SPACE;
        // A prefunded PDA still needs allocation and assignment.
        let needed = Rent::get()?
            .minimum_balance(size)
            .saturating_sub(account.lamports());
        if needed > 0 {
            sys::transfer(
                CpiContext::new(
                    system.key(),
                    sys::Transfer {
                        from: payer.to_account_info(),
                        to: account.clone(),
                    },
                ),
                needed,
            )?;
        }
        let coins = room.coins();
        let winner = room.winner();
        let seeds: &[&[&[u8]]] = &[&[
            b"player",
            &room.week().to_le_bytes(),
            coins[0].as_ref(),
            coins[1].as_ref(),
            winner.as_ref(),
            &[bump],
        ]];
        sys::allocate(
            CpiContext::new_with_signer(
                system.key(),
                sys::Allocate {
                    account_to_allocate: account.clone(),
                },
                seeds,
            ),
            size as u64,
        )?;
        sys::assign(
            CpiContext::new_with_signer(
                system.key(),
                sys::Assign {
                    account_to_assign: account.clone(),
                },
                seeds,
            ),
            &crate::ID,
        )?;
        Player::default()
    } else {
        require_keys_eq!(*account.owner, crate::ID);
        Player::try_deserialize(&mut &account.try_borrow_data()?[..])?
    };
    record.credit(index)?;
    record.try_serialize(&mut &mut account.try_borrow_mut_data()?[..])?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(week:i64)]
pub struct Claim<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(constraint=mint_lo.key()<mint_hi.key())]
    pub mint_lo: Box<Account<'info, Mint>>,
    pub mint_hi: Box<Account<'info, Mint>>,
    #[account(mut,seeds=[b"league".as_ref(),&week.to_le_bytes(),mint_lo.key().as_ref(),mint_hi.key().as_ref()],bump)]
    pub league: Account<'info, League>,
    #[account(mut,close=player,seeds=[b"player".as_ref(),&week.to_le_bytes(),mint_lo.key().as_ref(),mint_hi.key().as_ref(),player.key().as_ref()],bump)]
    pub record: Account<'info, Player>,
    #[account(mut,token::mint=mint_lo,token::authority=pool_lo,seeds=[b"pool".as_ref(),&week.to_le_bytes(),pool_pair_seed(&mint_lo.key(),&mint_hi.key(),0),pool_pair_seed(&mint_lo.key(),&mint_hi.key(),1),mint_lo.key().as_ref()],bump)]
    pub pool_lo: Box<Account<'info, TokenAccount>>,
    #[account(mut,token::mint=mint_hi,token::authority=pool_hi,seeds=[b"pool".as_ref(),&week.to_le_bytes(),pool_pair_seed(&mint_lo.key(),&mint_hi.key(),0),pool_pair_seed(&mint_lo.key(),&mint_hi.key(),1),mint_hi.key().as_ref()],bump)]
    pub pool_hi: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed,payer=player,associated_token::mint=mint_lo,associated_token::authority=player)]
    pub ata_lo: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed,payer=player,associated_token::mint=mint_hi,associated_token::authority=player)]
    pub ata_hi: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, anchor_spl::associated_token::AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn payout(c: &mut Claim, week: i64, bumps: [u8; 2]) -> Result<()> {
    require!(
        claimable(week, Clock::get()?.unix_timestamp),
        MeasurementError::Unavailable
    );
    require!(
        valid_pair(c.mint_lo.key(), c.mint_hi.key()),
        MeasurementError::InvalidMintPair
    );
    let pay = c
        .league
        .share(c.record.wins, [c.pool_lo.amount, c.pool_hi.amount])?;
    let lo = c.mint_lo.key();
    let hi = c.mint_hi.key();
    let pair_seeds = [pool_pair_seed(&lo, &hi, 0), pool_pair_seed(&lo, &hi, 1)];
    for (i, pool, ata) in [(0, &c.pool_lo, &c.ata_lo), (1, &c.pool_hi, &c.ata_hi)] {
        send(
            &c.token_program,
            pool,
            ata,
            pool.to_account_info(),
            pay[i],
            &[&[
                b"pool",
                &week.to_le_bytes(),
                pair_seeds[0],
                pair_seeds[1],
                pool.mint.as_ref(),
                &[bumps[i]],
            ]],
        )?;
    }
    Ok(())
}
