use super::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

#[derive(Accounts)]
#[instruction(stake:[u64;2],session:Pubkey)]
pub struct CreateRoom<'info> {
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
#[derive(Accounts)]
pub struct JoinRoom<'info> {
    #[account(mut)]
    pub b: Signer<'info>,
    #[account(mut,has_one=mint_b)]
    pub room: Box<Account<'info, Room>>,
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(mut,constraint=source_b.owner==b.key(),constraint=source_b.mint==room.mint_b)]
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

    #[account(mut,constraint=aa.owner==room.a,constraint=aa.mint==room.mint_a)]
    pub aa: Box<Account<'info, TokenAccount>>,
    #[account(mut,constraint=ab.owner==room.a,constraint=ab.mint==room.mint_b)]
    pub ab: Box<Account<'info, TokenAccount>>,
    #[account(mut,constraint=ba.owner==room.b,constraint=ba.mint==room.mint_a)]
    pub ba: Box<Account<'info, TokenAccount>>,
    #[account(mut,constraint=bb.owner==room.b,constraint=bb.mint==room.mint_b)]
    pub bb: Box<Account<'info, TokenAccount>>,

    #[account(init_if_needed,payer=payer,token::mint=mint_a,token::authority=pool_a,seeds=[b"pool".as_ref(),&room.week().to_le_bytes(),mint_a.key().as_ref()],bump)]
    pub pool_a: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed,payer=payer,token::mint=mint_b,token::authority=pool_b,seeds=[b"pool".as_ref(),&room.week().to_le_bytes(),mint_b.key().as_ref()],bump)]
    pub pool_b: Box<Account<'info, TokenAccount>>,

    #[account(init_if_needed,payer=payer,space=8+League::INIT_SPACE,seeds=[b"league".as_ref(),&room.week().to_le_bytes(),room.coins()[0].as_ref(),room.coins()[1].as_ref()],bump)]
    pub league: Account<'info, League>,
    #[account(init_if_needed,payer=payer,space=8+Pair::INIT_SPACE,seeds=[b"pair",ordered(room.a,room.b)[0].as_ref(),ordered(room.a,room.b)[1].as_ref(),&room.day().to_le_bytes()],bump)]
    pub pair: Account<'info, Pair>,
    #[account(mut,address=room.a)]
    pub a: SystemAccount<'info>,
    #[account(mut,address=room.b)]
    pub b: SystemAccount<'info>,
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
    const BONK: Pubkey = pubkey!("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    const PENGU: Pubkey = pubkey!("2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv");
    if cfg!(feature = "mainnet") {
        (a == BONK && b == PENGU) || (a == PENGU && b == BONK)
    } else {
        // Pools are mint-scoped. Never share the live test pair's fees with
        // another league. Disposable E2E pairs use fresh unrelated mints.
        let live =
            [0u8, 1].map(|i| Pubkey::find_program_address(&[b"test_mint", &[i]], &crate::ID).0);
        a != b && live.contains(&a) == live.contains(&b)
    }
}

pub(super) fn room_top_up(crank_rent: u64) -> u64 {
    crank_rent + 1_000_000 + HOST_SHARE
}

pub fn create(c: &mut CreateRoom, stake: [u64; 2], session: Pubkey) -> Result<()> {
    if !valid_pair(c.mint_a.key(), c.mint_b.key()) {
        #[cfg(feature = "mainnet")]
        return err!(MeasurementError::InvalidMintPair);
        #[cfg(not(feature = "mainnet"))]
        return err!(MeasurementError::BadStake);
    }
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
    let r = &mut c.room;
    r.a = c.a.key();
    r.session_a = session;
    r.stake = stake;
    r.mint_a = c.mint_a.key();
    r.mint_b = c.mint_b.key();
    r.phase = WAITING;
    r.created_at = Clock::get()?.unix_timestamp;
    c.choice_a.init(r.a, 0);
    let (m, d) = scheduled_tick(r.key(), Pubkey::default());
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
        &c.token_program,
        &c.source_a,
        &c.vault_a,
        c.a.to_account_info(),
        stake[0],
        &[],
    )
}
pub fn join(c: &mut JoinRoom, session: Pubkey) -> Result<()> {
    let r = &mut c.room;
    require_eq!(r.phase, WAITING);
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
    c.choice_b.init(b, 1);
    send(
        &c.token_program,
        &c.source_b,
        &c.vault_b,
        c.b.to_account_info(),
        r.stake[1],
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
// The caller may pay settlement costs, but cannot pick a different
// token account with the same owner and an outstanding delegate.
pub fn recipient(owner: Pubkey, mint: Pubkey) -> Pubkey {
    let ata = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    Pubkey::find_program_address(&[owner.as_ref(), token::ID.as_ref(), mint.as_ref()], &ata).0
}
pub fn settle_once(c: &mut Settle, bump: u8, player_bump: u8) -> Result<()> {
    let r = &mut c.room;
    require!(
        r.phase == engine::DONE && !r.settled,
        MeasurementError::BadPhase
    );
    for account in [&c.aa, &c.ab, &c.ba, &c.bb] {
        require_keys_eq!(account.key(), recipient(account.owner, account.mint));
    }
    let result = r.game.result;
    require!(
        matches!(
            result,
            engine::A | engine::B | engine::DRAW | engine::INVALID
        ),
        MeasurementError::BadPhase
    );
    r.settled = true;
    let seeds: &[&[&[u8]]] = &[&[b"room", r.a.as_ref(), r.session_a.as_ref(), &[bump]]];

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
            send(
                &c.token_program,
                vault,
                to,
                r.to_account_info(),
                amount,
                seeds,
            )?;
        }
        close_vault(
            &c.token_program,
            vault,
            destination.to_account_info(),
            r,
            bump,
        )?;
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
    #[account(mut,token::mint=mint_lo,token::authority=pool_lo,seeds=[b"pool".as_ref(),&week.to_le_bytes(),mint_lo.key().as_ref()],bump)]
    pub pool_lo: Box<Account<'info, TokenAccount>>,
    #[account(mut,token::mint=mint_hi,token::authority=pool_hi,seeds=[b"pool".as_ref(),&week.to_le_bytes(),mint_hi.key().as_ref()],bump)]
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
                pool.mint.as_ref(),
                &[bumps[i]],
            ]],
        )?;
    }
    Ok(())
}
