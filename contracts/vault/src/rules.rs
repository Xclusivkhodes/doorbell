//! Rule validation and the deterministic rule engine.
//!
//! For a deposit of `A` of `token` into sub-account `S`:
//! 1. Splits and beneficiary shares, in rule order: `x = floor(A * bps / 10_000)` each.
//! 2. Time locks on what remains: `lock = floor(remaining * bps / 10_000)`.
//! 3. The rest is credited to `S`'s free balance.
//! 4. Sweeps: anything in the free balance above `threshold` goes to `dest`.
//!
//! Rounding dust always stays with `S`, so `A == routed + locked + free_added` exactly.

use soroban_sdk::{token::TokenClient, Address, Env, MuxedAddress, Vec};

use crate::error::Error;
use crate::events::{Moved, PayoutToClaim};
use crate::storage;
use crate::types::{Balance, Dest, Rule, SpendPolicy, Tranche};

pub const BPS_DENOM: u32 = 10_000;
pub const MAX_RULES: u32 = 8;
pub const MAX_SHARES: u32 = 8;
/// Max transfer/move legs one deposit can trigger (splits + shares + sweeps).
/// Measured on testnet (G3): each external leg emits a ~188-byte SAC event and
/// the tx event budget is 16 KiB.
pub const MAX_ROUTES: u32 = 16;
pub const MAX_TRANCHES: u32 = 16;
pub const MAX_LOCK_SECS: u64 = 10 * 365 * 24 * 60 * 60;
pub const MAX_LABEL_BYTES: u32 = 32;
pub const MAX_ALLOWED_DESTS: u32 = 8;

pub fn bps_of(amount: i128, bps: u32) -> Result<i128, Error> {
    amount
        .checked_mul(bps as i128)
        .map(|v| v / BPS_DENOM as i128)
        .ok_or(Error::Overflow)
}

fn rule_token(r: &Rule) -> Option<Address> {
    match r {
        Rule::Split(s) => s.token.clone(),
        Rule::Beneficiaries(b) => b.token.clone(),
        Rule::TimeLock(t) => t.token.clone(),
        Rule::SweepOver(s) => s.token.clone(),
    }
}

/// bps this rule takes off the top of a deposit (splits + beneficiaries only).
fn split_bps(r: &Rule) -> u32 {
    match r {
        Rule::Split(s) => s.bps,
        Rule::Beneficiaries(b) => b.shares.iter().map(|s| s.bps).sum(),
        _ => 0,
    }
}

fn check_bps(bps: u32) -> Result<(), Error> {
    if bps == 0 || bps > BPS_DENOM {
        Err(Error::BpsOutOfRange)
    } else {
        Ok(())
    }
}

/// Validates a rule list for sub-account `self_id` (0 while registering).
pub fn validate(env: &Env, self_id: u64, rules: &Vec<Rule>) -> Result<(), Error> {
    if rules.len() > MAX_RULES {
        return Err(Error::TooManyRules);
    }
    let now = env.ledger().timestamp();
    let tokens = storage::tokens(env);
    // Paying the vault itself would cut liabilities without moving tokens,
    // silently turning the sub-account's money into admin-claimable slack.
    let me = env.current_contract_address();
    for r in rules.iter() {
        if let Some(t) = rule_token(&r) {
            if !tokens.contains_key(t) {
                return Err(Error::TokenNotAllowed);
            }
        }
        match &r {
            Rule::Split(s) => {
                check_bps(s.bps)?;
                match &s.dest {
                    Dest::Sub(id) => {
                        if *id == 0 || *id == self_id || storage::sub(env, *id).is_none() {
                            return Err(Error::BadDest);
                        }
                    }
                    Dest::External(to) => {
                        if *to == me {
                            return Err(Error::BadDest);
                        }
                    }
                }
            }
            Rule::Beneficiaries(b) => {
                if b.shares.is_empty() || b.shares.len() > MAX_SHARES {
                    return Err(Error::BadShares);
                }
                for s in b.shares.iter() {
                    check_bps(s.bps)?;
                    if s.to == me {
                        return Err(Error::BadDest);
                    }
                }
            }
            Rule::TimeLock(t) => {
                check_bps(t.bps)?;
                if t.release_at <= now || t.release_at > now.saturating_add(MAX_LOCK_SECS) {
                    return Err(Error::BadReleaseTime);
                }
            }
            Rule::SweepOver(s) => {
                if s.threshold < 0 {
                    return Err(Error::BadThreshold);
                }
                if s.dest == me {
                    return Err(Error::BadDest);
                }
            }
        }
    }
    let mut routes: u32 = 0;
    for r in rules.iter() {
        routes += match &r {
            Rule::Split(_) | Rule::SweepOver(_) => 1,
            Rule::Beneficiaries(b) => b.shares.len(),
            Rule::TimeLock(_) => 0,
        };
    }
    if routes > MAX_ROUTES {
        return Err(Error::TooManyRoutes);
    }
    // Splits applying to any one token must not exceed 100%. Rules with
    // `token: None` apply to every token.
    let mut any: u32 = 0;
    for r in rules.iter() {
        if rule_token(&r).is_none() {
            any = any.checked_add(split_bps(&r)).ok_or(Error::Overflow)?;
        }
    }
    if any > BPS_DENOM {
        return Err(Error::BpsSumTooHigh);
    }
    for r in rules.iter() {
        if let Some(t) = rule_token(&r) {
            let mut sum = any;
            for q in rules.iter() {
                if rule_token(&q).as_ref() == Some(&t) {
                    sum = sum.checked_add(split_bps(&q)).ok_or(Error::Overflow)?;
                }
            }
            if sum > BPS_DENOM {
                return Err(Error::BpsSumTooHigh);
            }
        }
    }
    Ok(())
}

pub fn validate_policy(p: &SpendPolicy) -> Result<(), Error> {
    if p.per_tx_max < 0 || p.period_max < 0 || p.allowed_dests.len() > MAX_ALLOWED_DESTS {
        return Err(Error::BadPolicy);
    }
    if p.period_max > 0 && p.period_secs == 0 {
        return Err(Error::BadPolicy);
    }
    Ok(())
}

/// A limit where 0 means "no limit": `new` is at least as strict as `old`.
fn limit_tighter(new: i128, old: i128) -> bool {
    old == 0 || (new > 0 && new <= old)
}

/// True when `new` allows nothing that `old` did not: every cap is equal or
/// lower, the rate window is equal or longer, and the destination list is a
/// subset. An owner may apply such a change alone; loosening needs the admin too.
pub fn policy_tightens(new: &SpendPolicy, old: &SpendPolicy) -> bool {
    if !limit_tighter(new.per_tx_max, old.per_tx_max) {
        return false;
    }
    if old.period_max > 0
        && (new.period_max == 0
            || new.period_max > old.period_max
            || new.period_secs < old.period_secs)
    {
        return false;
    }
    if !old.allowed_dests.is_empty()
        && (new.allowed_dests.is_empty()
            || new
                .allowed_dests
                .iter()
                .any(|d| !old.allowed_dests.contains(&d)))
    {
        return false;
    }
    true
}

fn matches(rule_token: &Option<Address>, token: &Address) -> bool {
    match rule_token {
        None => true,
        Some(t) => t == token,
    }
}

/// What one deposit did (all amounts in the deposit's token).
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Applied {
    pub to_subs: i128,
    pub paid_out: i128,
    pub to_claims: i128,
    pub locked: i128,
    pub kept: i128,
}

/// Pays `amount` out of the vault. A failing transfer (no trustline,
/// deauthorized, ...) never aborts the credit: it becomes a claim.
/// Returns whether the transfer went through.
pub fn pay_external(env: &Env, token: &Address, to: &Address, amount: i128) -> Result<bool, Error> {
    let me = env.current_contract_address();
    let client = TokenClient::new(env, token);
    let dest = MuxedAddress::from(to.clone());
    match client.try_transfer(&me, &dest, &amount) {
        Ok(Ok(())) => {
            storage::add_liab(env, token, -amount)?;
            Ok(true)
        }
        _ => {
            let c = storage::claim(env, to, token)
                .checked_add(amount)
                .ok_or(Error::Overflow)?;
            storage::set_claim(env, to, token, c);
            PayoutToClaim {
                to: to.clone(),
                token: token.clone(),
                amount,
            }
            .publish(env);
            Ok(false)
        }
    }
}

fn route(
    env: &Env,
    sub_id: u64,
    token: &Address,
    dest: &Dest,
    amount: i128,
    out: &mut Applied,
) -> Result<(), Error> {
    if amount == 0 {
        return Ok(());
    }
    match dest {
        Dest::Sub(id) => {
            let mut b = storage::bal(env, *id, token);
            b.free = b.free.checked_add(amount).ok_or(Error::Overflow)?;
            storage::set_bal(env, *id, token, &b);
            out.to_subs += amount;
            Moved {
                to_sub: *id,
                from_sub: sub_id,
                token: token.clone(),
                amount,
            }
            .publish(env);
        }
        Dest::External(to) => {
            if pay_external(env, token, to, amount)? {
                out.paid_out += amount;
            } else {
                out.to_claims += amount;
            }
        }
    }
    Ok(())
}

/// Moves matured tranches into the free balance.
pub fn release_matured(env: &Env, b: &mut Balance) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    let mut keep = Vec::new(env);
    for t in b.locked.iter() {
        if t.release_at <= now {
            b.free = b.free.checked_add(t.amount).ok_or(Error::Overflow)?;
        } else {
            keep.push_back(t);
        }
    }
    b.locked = keep;
    Ok(())
}

fn add_tranche(b: &mut Balance, release_at: u64, amount: i128) -> Result<bool, Error> {
    for i in 0..b.locked.len() {
        let mut t = b.locked.get_unchecked(i);
        if t.release_at == release_at {
            t.amount = t.amount.checked_add(amount).ok_or(Error::Overflow)?;
            b.locked.set(i, t);
            return Ok(true);
        }
    }
    if b.locked.len() >= MAX_TRANCHES {
        return Ok(false);
    }
    b.locked.push_back(Tranche { release_at, amount });
    Ok(true)
}

/// Credits `amount` (already in the vault and not yet owed to anyone) to
/// `sub_id` and runs its rules. Raises liabilities by `amount` minus what is
/// paid out externally.
pub fn apply_deposit(
    env: &Env,
    sub_id: u64,
    rules: &Vec<Rule>,
    token: &Address,
    amount: i128,
) -> Result<Applied, Error> {
    storage::add_liab(env, token, amount)?;
    let mut out = Applied::default();
    let mut remaining = amount;
    // 1. splits + beneficiaries
    for r in rules.iter() {
        match &r {
            Rule::Split(s) if matches(&s.token, token) => {
                let x = bps_of(amount, s.bps)?;
                route(env, sub_id, token, &s.dest, x, &mut out)?;
                remaining -= x;
            }
            Rule::Beneficiaries(b) if matches(&b.token, token) => {
                for share in b.shares.iter() {
                    let x = bps_of(amount, share.bps)?;
                    route(env, sub_id, token, &Dest::External(share.to), x, &mut out)?;
                    remaining -= x;
                }
            }
            _ => {}
        }
    }
    // 2. time locks
    let mut bal = storage::bal(env, sub_id, token);
    release_matured(env, &mut bal)?;
    for r in rules.iter() {
        if let Rule::TimeLock(t) = &r {
            if !matches(&t.token, token) || remaining == 0 {
                continue;
            }
            let lock = bps_of(remaining, t.bps)?;
            if lock == 0 {
                continue;
            }
            if t.release_at > env.ledger().timestamp() && add_tranche(&mut bal, t.release_at, lock)?
            {
                remaining -= lock;
                out.locked += lock;
            }
            // matured or tranche list full: stays free
        }
    }
    // 3. credit the rest
    bal.free = bal.free.checked_add(remaining).ok_or(Error::Overflow)?;
    out.kept = remaining;
    // 4. sweeps (may also move older free balance)
    for r in rules.iter() {
        if let Rule::SweepOver(s) = &r {
            if matches(&s.token, token) && bal.free > s.threshold {
                let x = bal.free - s.threshold;
                bal.free = s.threshold;
                out.kept -= x;
                route(
                    env,
                    sub_id,
                    token,
                    &Dest::External(s.dest.clone()),
                    x,
                    &mut out,
                )?;
            }
        }
    }
    storage::set_bal(env, sub_id, token, &bal);
    Ok(out)
}
