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
    #[account(mut,has_one=a,seeds=[b"room",a.key().as_ref(),room.session_a.as_ref()],bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(mut,seeds=[b"vault",room.key().as_ref(),&[0]],bump)]
    pub vault_a: Box<Account<'info, TokenAccount>>,

    #[account(mut,constraint=source_a.owner==a.key(),constraint=source_a.mint==room.mint_a)]
    pub source_a: Box<Account<'info, TokenAccount>>,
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
    #[account(mut,seeds=[b"room",room.a.as_ref(),room.session_a.as_ref()],bump)]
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

    #[account(init_if_needed,payer=payer,token::mint=mint_a,token::authority=community_a,seeds=[b"community",mint_a.key().as_ref()],bump)]
    pub community_a: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed,payer=payer,token::mint=mint_b,token::authority=community_b,seeds=[b"community",mint_b.key().as_ref()],bump)]
    pub community_b: Box<Account<'info, TokenAccount>>,

    #[account(init_if_needed,payer=payer,space=8+League::INIT_SPACE,seeds=[b"league".as_ref(),&room.week().to_le_bytes()],bump)]
    pub league: Account<'info, League>,
    #[account(init_if_needed,payer=payer,space=8+Pair::INIT_SPACE,seeds=[b"pair",ordered(room.a,room.b)[0].as_ref(),ordered(room.a,room.b)[1].as_ref(),&room.day().to_le_bytes()],bump)]
    pub pair: Account<'info, Pair>,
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
        a != b
    }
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
        rent + 1_000_000,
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
        r.stake[0],
        &[&[b"room", r.a.as_ref(), r.session_a.as_ref(), &[bump]]],
    )
}
// The caller may pay settlement costs, but cannot pick a different
// token account with the same owner and an outstanding delegate.
pub fn recipient(owner: Pubkey, mint: Pubkey) -> Pubkey {
    let ata = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    Pubkey::find_program_address(&[owner.as_ref(), token::ID.as_ref(), mint.as_ref()], &ata).0
}
pub fn settle_once(c: &mut Settle, bump: u8) -> Result<()> {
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
    for (index, vault, own, other, community, loses) in [
        (
            0,
            &c.vault_a,
            &c.aa,
            &c.ba,
            &c.community_a,
            result == engine::B,
        ),
        (
            1,
            &c.vault_b,
            &c.bb,
            &c.ab,
            &c.community_b,
            result == engine::A,
        ),
    ] {
        let (amount, fee) = if loses {
            engine::split(r.stake[index])
        } else {
            (r.stake[index], 0)
        };
        send(
            &c.token_program,
            vault,
            if loses { other } else { own },
            r.to_account_info(),
            amount,
            seeds,
        )?;
        send(
            &c.token_program,
            vault,
            community,
            r.to_account_info(),
            fee,
            seeds,
        )?;
    }
    c.league.record(&mut c.pair, result);
    Ok(())
}
impl League {
    pub fn record(&mut self, pair: &mut Pair, result: u8) {
        if !pair.counted && matches!(result, engine::A | engine::B) {
            let delta = if result == engine::A { 1 } else { -1 };
            self.net[0] += delta;
            self.net[1] -= delta;
            pair.counted = true;
        }
    }
}
