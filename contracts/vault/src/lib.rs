//! # doorbell-vault
//!
//! One contract, many customers. Each sub-account gets a Protocol 30 `W…`
//! deposit address (this contract's id + the sub-account id, CAP-84), and its
//! own rules run when money arrives:
//!
//! * **atomic path** — `deposit(from, token, W…, amount)` pulls the funds and
//!   runs the rules in the sender's transaction (no trust beyond this contract);
//! * **keeper path** — anyone pays the `W…` address with a plain SAC
//!   `transfer`; a keeper reads the `transfer` event (`to_muxed_id`) and calls
//!   `credit`. Keepers can only attribute funds that already arrived
//!   (solvency check) in strictly increasing event order (cursor).
//!
//! Unaudited. Testnet only.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, Address, Env, MuxedAddress, String, Vec,
};

mod error;
mod events;
pub mod rules;
mod storage;
mod types;

#[cfg(test)]
mod test;
#[cfg(test)]
mod test_golden_validation;
#[cfg(test)]
mod test_hardening;

pub use error::Error;
pub use types::*;

use events::{
    Claimed, Credited, DustSkipped, Frozen, HouseAssigned, PolicySet, QuarantineDropped,
    QuarantineReleased, Quarantined, RulesSet, SlackClaimed, SubRegistered, TokenAllowed,
    Unattributed, Withdrawn,
};
use storage::Key;

pub const HOUSE: u64 = 0;
pub const MAX_KEEPERS: u32 = 5;
pub const MAX_TOKENS: u32 = 8;
pub const MAX_BATCH: u32 = 32;

#[contract]
pub struct Vault;

fn require_admin(env: &Env) {
    storage::admin(env).require_auth();
}

fn require_controller(env: &Env, sub: &SubAccount) {
    match sub.controller {
        Controller::Admin => require_admin(env),
        Controller::Owner => sub.owner.require_auth(),
    }
}

fn not_paused(env: &Env) -> Result<(), Error> {
    if storage::paused(env) {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

fn vault_balance(env: &Env, token: &Address) -> i128 {
    TokenClient::new(env, token).balance(&env.current_contract_address())
}

fn credit_one(env: &Env, d: &Deposit) -> Result<(), Error> {
    match storage::sub(env, d.sub_id) {
        Some(sub) => {
            let a = rules::apply_deposit(env, d.sub_id, &sub.rules, &d.token, d.amount)?;
            Credited {
                sub_id: d.sub_id,
                token: d.token.clone(),
                amount: d.amount,
                event_id: d.event_id,
                to_subs: a.to_subs,
                paid_out: a.paid_out,
                to_claims: a.to_claims,
                locked: a.locked,
                kept: a.kept,
            }
            .publish(env);
        }
        None => {
            // Unknown id: park it with the house account. No rules run.
            let mut b = storage::bal(env, HOUSE, &d.token);
            b.free = b.free.checked_add(d.amount).ok_or(Error::Overflow)?;
            storage::set_bal(env, HOUSE, &d.token, &b);
            storage::add_liab(env, &d.token, d.amount)?;
            Unattributed {
                event_id: d.event_id,
                sub_id: d.sub_id,
                token: d.token.clone(),
                amount: d.amount,
            }
            .publish(env);
        }
    }
    Ok(())
}

#[contractimpl]
impl Vault {
    /// `admin` is normally a doorbell-guardian account. `keeper` may call `credit`.
    pub fn __constructor(env: Env, admin: Address, keeper: Address) {
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Keepers, &Vec::from_array(&env, [keeper]));
        s.set(&Key::NextSubId, &1u64);
        s.set(&Key::Cursor, &0u128);
        s.set(&Key::Paused, &false);
        storage::bump_instance(&env);
    }

    // ---------------- admin ----------------

    /// Allow-list a token (a Stellar Asset Contract). Deposits below `min_credit` are skipped as dust.
    pub fn allow_token(env: Env, token: Address, min_credit: i128) -> Result<(), Error> {
        require_admin(&env);
        if min_credit < 0 {
            return Err(Error::InvalidAmount);
        }
        let mut t = storage::tokens(&env);
        if !t.contains_key(token.clone()) && t.len() >= MAX_TOKENS {
            return Err(Error::TooManyTokens);
        }
        t.set(token.clone(), min_credit);
        env.storage().instance().set(&Key::Tokens, &t);
        TokenAllowed { token, min_credit }.publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    pub fn set_keepers(env: Env, keepers: Vec<Address>) -> Result<(), Error> {
        require_admin(&env);
        if keepers.len() > MAX_KEEPERS {
            return Err(Error::TooManyKeepers);
        }
        env.storage().instance().set(&Key::Keepers, &keepers);
        storage::bump_instance(&env);
        Ok(())
    }

    pub fn pause(env: Env, paused: bool) {
        require_admin(&env);
        env.storage().instance().set(&Key::Paused, &paused);
        storage::bump_instance(&env);
    }

    /// Create a sub-account. Its deposit address is `W(this contract, id)`.
    pub fn register_sub(
        env: Env,
        owner: Address,
        label: String,
        controller: Controller,
        rules: Vec<Rule>,
        policy: SpendPolicy,
    ) -> Result<u64, Error> {
        require_admin(&env);
        if label.len() > rules::MAX_LABEL_BYTES {
            return Err(Error::LabelTooLong);
        }
        rules::validate(&env, 0, &rules)?;
        rules::validate_policy(&policy)?;
        let id = storage::next_sub_id(&env);
        let count = rules.len();
        storage::set_sub(
            &env,
            id,
            &SubAccount {
                owner: owner.clone(),
                label: label.clone(),
                controller,
                frozen: false,
                rules,
                policy,
            },
        );
        env.storage()
            .instance()
            .set(&Key::NextSubId, &id.checked_add(1).ok_or(Error::Overflow)?);
        SubRegistered {
            sub_id: id,
            owner,
            label,
        }
        .publish(&env);
        RulesSet { sub_id: id, count }.publish(&env);
        storage::bump_instance(&env);
        Ok(id)
    }

    pub fn freeze_sub(env: Env, sub_id: u64, frozen: bool) -> Result<(), Error> {
        require_admin(&env);
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        s.frozen = frozen;
        storage::set_sub(&env, sub_id, &s);
        Frozen { sub_id, frozen }.publish(&env);
        Ok(())
    }

    /// Take tokens nobody is owed (dust, direct transfers without an id). Never touches liabilities.
    pub fn claim_slack(env: Env, token: Address, to: Address, amount: i128) -> Result<(), Error> {
        require_admin(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > Self::slack(env.clone(), token.clone()) {
            return Err(Error::ExceedsSlack);
        }
        TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            MuxedAddress::from(to.clone()),
            &amount,
        );
        SlackClaimed { token, to, amount }.publish(&env);
        Ok(())
    }

    // ---------------- controller ----------------

    pub fn set_rules(env: Env, sub_id: u64, rules: Vec<Rule>) -> Result<(), Error> {
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        require_controller(&env, &s);
        rules::validate(&env, sub_id, &rules)?;
        let count = rules.len();
        s.rules = rules;
        storage::set_sub(&env, sub_id, &s);
        RulesSet { sub_id, count }.publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    /// Change a sub-account's spending policy. Admin-controlled: the admin.
    /// Owner-controlled: the owner alone may only *tighten* it; loosening
    /// needs the owner and the admin, so a stolen owner key cannot lift its
    /// own limits.
    pub fn set_policy(env: Env, sub_id: u64, policy: SpendPolicy) -> Result<(), Error> {
        let mut s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        rules::validate_policy(&policy)?;
        let tightened = rules::policy_tightens(&policy, &s.policy);
        match s.controller {
            Controller::Admin => require_admin(&env),
            Controller::Owner => {
                s.owner.require_auth();
                if !tightened {
                    require_admin(&env);
                }
            }
        }
        s.policy = policy;
        storage::set_sub(&env, sub_id, &s);
        PolicySet { sub_id, tightened }.publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    /// Move unattributed funds (a payment to an unknown sub id) from the house
    /// account to `to_sub`. Runs `to_sub`'s rules, like a late deposit.
    pub fn assign_house(env: Env, token: Address, to_sub: u64, amount: i128) -> Result<(), Error> {
        require_admin(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if storage::sub(&env, to_sub).is_none() {
            return Err(Error::UnknownSub);
        }
        let mut h = storage::bal(&env, HOUSE, &token);
        if h.free < amount {
            return Err(Error::InsufficientFunds);
        }
        h.free -= amount;
        storage::set_bal(&env, HOUSE, &token, &h);
        storage::add_liab(&env, &token, -amount)?;
        credit_one(
            &env,
            &Deposit {
                event_id: 0,
                token: token.clone(),
                sub_id: to_sub,
                amount,
            },
        )?;
        HouseAssigned {
            to_sub,
            token,
            amount,
        }
        .publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    // ---------------- money in ----------------

    /// Atomic path: pulls `amount` from `from` and runs the sub-account's rules
    /// in this transaction. `to` must be a W address of this vault.
    pub fn deposit(
        env: Env,
        from: Address,
        token: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), Error> {
        from.require_auth();
        not_paused(&env)?;
        let me = env.current_contract_address();
        let sub_id = to.id().ok_or(Error::NotMuxed)?;
        if to.address() != me {
            return Err(Error::NotMuxed);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount < storage::min_credit(&env, &token)? {
            return Err(Error::BelowMinimum);
        }
        if storage::sub(&env, sub_id).is_none() {
            return Err(Error::UnknownSub);
        }
        // Plain (non-muxed) destination: keepers ignore this transfer, so it is never counted twice.
        TokenClient::new(&env, &token).transfer(&from, MuxedAddress::from(me), &amount);
        credit_one(
            &env,
            &Deposit {
                event_id: 0,
                token,
                sub_id,
                amount,
            },
        )?;
        storage::bump_instance(&env);
        Ok(())
    }

    /// Keeper path: attribute already-arrived payments (from SAC `transfer`
    /// events to `W(this, sub_id)`) and run each sub-account's rules.
    /// Returns how many deposits were credited (dust is skipped).
    pub fn credit(env: Env, keeper: Address, batch: Vec<Deposit>) -> Result<u32, Error> {
        keeper.require_auth();
        if !storage::keepers(&env).contains(&keeper) {
            return Err(Error::NotKeeper);
        }
        not_paused(&env)?;
        if batch.is_empty() || batch.len() > MAX_BATCH {
            return Err(Error::BadBatch);
        }
        let mut cursor = storage::cursor(&env);
        let mut credited = 0u32;
        for d in batch.iter() {
            if d.event_id <= cursor {
                return Err(Error::Replay);
            }
            cursor = d.event_id;
            // Zero-amount transfers (anyone can send them) and dust are skipped,
            // not rejected, so spam cannot stall the keeper queue.
            if d.amount <= 0 || d.amount < storage::min_credit(&env, &d.token)? {
                DustSkipped {
                    event_id: d.event_id,
                    token: d.token.clone(),
                    amount: d.amount,
                }
                .publish(&env);
                continue;
            }
            // Solvency: never promise more than the vault actually holds.
            let owed = storage::liab(&env, &d.token)
                .checked_add(d.amount)
                .ok_or(Error::Overflow)?;
            if owed > vault_balance(&env, &d.token) {
                return Err(Error::Insolvent);
            }
            credit_one(&env, &d)?;
            credited += 1;
        }
        env.storage().instance().set(&Key::Cursor, &cursor);
        storage::bump_instance(&env);
        Ok(credited)
    }

    /// Keeper path, escape hatch: move the cursor past one payment that
    /// `credit` cannot process, so it cannot stall every payment behind it.
    /// Example: a USDC payment clawed back by the issuer before it was
    /// credited (the vault no longer holds it, so `credit` is `Insolvent`).
    /// Nothing is credited and no tokens move; the payment is parked for the
    /// admin (`release_quarantined` / `drop_quarantined`). `reason` is the
    /// vault error code `credit` returned for this deposit alone (0 = host error).
    pub fn quarantine(
        env: Env,
        keeper: Address,
        deposit: Deposit,
        reason: u32,
    ) -> Result<(), Error> {
        keeper.require_auth();
        if !storage::keepers(&env).contains(&keeper) {
            return Err(Error::NotKeeper);
        }
        not_paused(&env)?;
        if deposit.event_id <= storage::cursor(&env) {
            return Err(Error::Replay);
        }
        storage::set_quarantine(
            &env,
            deposit.event_id,
            &QuarantineEntry {
                token: deposit.token.clone(),
                sub_id: deposit.sub_id,
                amount: deposit.amount,
                reason,
            },
        );
        env.storage()
            .instance()
            .set(&Key::Cursor, &deposit.event_id);
        Quarantined {
            sub_id: deposit.sub_id,
            event_id: deposit.event_id,
            token: deposit.token,
            amount: deposit.amount,
            reason,
        }
        .publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    /// Credit a quarantined payment after all, up to the amount the keeper
    /// reported (the admin may pass less, e.g. what is left after a partial
    /// clawback). Solvency-checked; runs the sub-account's rules (unknown id: house).
    pub fn release_quarantined(env: Env, event_id: u128, amount: i128) -> Result<(), Error> {
        require_admin(&env);
        let q = storage::quarantine(&env, event_id).ok_or(Error::NotQuarantined)?;
        if amount <= 0 || amount > q.amount {
            return Err(Error::InvalidAmount);
        }
        storage::min_credit(&env, &q.token)?;
        let owed = storage::liab(&env, &q.token)
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        if owed > vault_balance(&env, &q.token) {
            return Err(Error::Insolvent);
        }
        storage::remove_quarantine(&env, event_id);
        credit_one(
            &env,
            &Deposit {
                event_id,
                token: q.token.clone(),
                sub_id: q.sub_id,
                amount,
            },
        )?;
        QuarantineReleased {
            sub_id: q.sub_id,
            event_id,
            token: q.token,
            amount,
        }
        .publish(&env);
        storage::bump_instance(&env);
        Ok(())
    }

    /// Forget a quarantined payment. Any of it the vault still holds stays as slack.
    pub fn drop_quarantined(env: Env, event_id: u128) -> Result<(), Error> {
        require_admin(&env);
        storage::quarantine(&env, event_id).ok_or(Error::NotQuarantined)?;
        storage::remove_quarantine(&env, event_id);
        QuarantineDropped { event_id }.publish(&env);
        Ok(())
    }

    // ---------------- upkeep ----------------

    /// Permissionless TTL upkeep: extends the instance (and code), every
    /// token's liabilities, and for each listed sub-account its record,
    /// balances and spend windows, so idle accounts never get archived.
    /// Returns how many persistent entries were extended.
    pub fn extend_ttl(env: Env, sub_ids: Vec<u64>) -> Result<u32, Error> {
        if sub_ids.len() > MAX_BATCH {
            return Err(Error::BadBatch);
        }
        storage::bump_instance(&env);
        let tokens = storage::tokens(&env).keys();
        let mut n = 0u32;
        for t in tokens.iter() {
            n += storage::bump_if_present(&env, &Key::Liab(t.clone())) as u32;
            n += storage::bump_if_present(&env, &Key::Bal(HOUSE, t.clone())) as u32;
        }
        for id in sub_ids.iter() {
            if id == HOUSE || !storage::bump_if_present(&env, &Key::Sub(id)) {
                continue;
            }
            n += 1;
            for t in tokens.iter() {
                n += storage::bump_if_present(&env, &Key::Bal(id, t.clone())) as u32;
                n += storage::bump_if_present(&env, &Key::Spent(id, t.clone())) as u32;
            }
        }
        Ok(n)
    }

    // ---------------- money out ----------------

    /// The owner takes money out of a sub-account's free (unlocked) balance,
    /// within its `SpendPolicy`. `to` may be a G/C address or a muxed M/W
    /// address (e.g. an exchange deposit). Allowed while paused (pause stops
    /// money coming in); blocked while the sub-account is frozen.
    /// Returns the free balance left.
    pub fn withdraw(
        env: Env,
        sub_id: u64,
        token: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<i128, Error> {
        let s = storage::sub(&env, sub_id).ok_or(Error::UnknownSub)?;
        s.owner.require_auth();
        if s.frozen {
            return Err(Error::Frozen);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let me = env.current_contract_address();
        let dest = to.address();
        if dest == me {
            return Err(Error::BadDest);
        }
        let p = &s.policy;
        if p.per_tx_max > 0 && amount > p.per_tx_max {
            return Err(Error::ExceedsPerTx);
        }
        if !p.allowed_dests.is_empty() && !p.allowed_dests.contains(&dest) {
            return Err(Error::DestNotAllowed);
        }
        if p.period_max > 0 {
            let now = env.ledger().timestamp();
            let mut w = storage::spent(&env, sub_id, &token);
            if w.spent == 0 || now >= w.start.saturating_add(p.period_secs) {
                w = SpendWindow {
                    start: now,
                    spent: 0,
                };
            }
            w.spent = w.spent.checked_add(amount).ok_or(Error::Overflow)?;
            if w.spent > p.period_max {
                return Err(Error::ExceedsPeriod);
            }
            storage::set_spent(&env, sub_id, &token, &w);
        }
        let mut b = storage::bal(&env, sub_id, &token);
        rules::release_matured(&env, &mut b)?;
        if b.free < amount {
            return Err(Error::InsufficientFunds);
        }
        b.free -= amount;
        storage::set_bal(&env, sub_id, &token, &b);
        storage::add_liab(&env, &token, -amount)?;
        TokenClient::new(&env, &token).transfer(&me, to.clone(), &amount);
        Withdrawn {
            sub_id,
            token,
            to: dest,
            to_muxed_id: to.id(),
            amount,
        }
        .publish(&env);
        storage::bump_instance(&env);
        Ok(b.free)
    }

    /// Pull a payout that could not be pushed (e.g. missing trustline).
    pub fn claim(env: Env, to: Address, token: Address) -> Result<i128, Error> {
        to.require_auth();
        let amount = storage::claim(&env, &to, &token);
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        storage::set_claim(&env, &to, &token, 0);
        storage::add_liab(&env, &token, -amount)?;
        TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            MuxedAddress::from(to.clone()),
            &amount,
        );
        Claimed { to, token, amount }.publish(&env);
        Ok(amount)
    }

    // ---------------- views ----------------

    pub fn config(env: Env) -> Config {
        Config {
            admin: storage::admin(&env),
            keepers: storage::keepers(&env),
            next_sub_id: storage::next_sub_id(&env),
            cursor: storage::cursor(&env),
            paused: storage::paused(&env),
            tokens: storage::tokens(&env).keys(),
        }
    }

    pub fn min_credit(env: Env, token: Address) -> Option<i128> {
        storage::tokens(&env).get(token)
    }

    pub fn sub(env: Env, sub_id: u64) -> Option<SubAccount> {
        storage::sub(&env, sub_id)
    }

    /// Balance with matured tranches already counted as free.
    pub fn balance(env: Env, sub_id: u64, token: Address) -> Balance {
        let mut b = storage::bal(&env, sub_id, &token);
        let _ = rules::release_matured(&env, &mut b);
        b
    }

    pub fn cursor(env: Env) -> u128 {
        storage::cursor(&env)
    }

    pub fn liabilities(env: Env, token: Address) -> i128 {
        storage::liab(&env, &token)
    }

    /// Tokens held but owed to nobody.
    pub fn slack(env: Env, token: Address) -> i128 {
        vault_balance(&env, &token) - storage::liab(&env, &token)
    }

    pub fn quarantined(env: Env, event_id: u128) -> Option<QuarantineEntry> {
        storage::quarantine(&env, event_id)
    }

    pub fn claimable(env: Env, to: Address, token: Address) -> i128 {
        storage::claim(&env, &to, &token)
    }

    /// Spending in the current policy window (zero once the window expired).
    pub fn spent(env: Env, sub_id: u64, token: Address) -> SpendWindow {
        let w = storage::spent(&env, sub_id, &token);
        let secs = storage::sub(&env, sub_id).map_or(0, |s| s.policy.period_secs);
        if env.ledger().timestamp() >= w.start.saturating_add(secs) {
            SpendWindow { start: 0, spent: 0 }
        } else {
            w
        }
    }
}
