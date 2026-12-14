use soroban_sdk::{contracttype, Address, Env, Map, Vec};

use crate::error::Error;
use crate::types::{Balance, QuarantineEntry, SpendWindow, SubAccount};

pub const DAY_IN_LEDGERS: u32 = 17_280;
pub const BUMP: u32 = 30 * DAY_IN_LEDGERS;
pub const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;

#[contracttype]
#[derive(Clone)]
pub enum Key {
    // instance
    Admin,
    Keepers,
    NextSubId,
    Cursor,
    Paused,
    /// Map<token, min_credit>
    Tokens,
    // persistent
    Sub(u64),
    Bal(u64, Address),
    Claim(Address, Address),
    Liab(Address),
    /// SpendWindow per (sub, token)
    Spent(u64, Address),
    /// QuarantineEntry per RPC event id
    Quarantine(u128),
}

pub fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(THRESHOLD, BUMP);
}

fn bump(env: &Env, key: &Key) {
    env.storage().persistent().extend_ttl(key, THRESHOLD, BUMP);
}

/// Extends a persistent entry's TTL if it exists. Returns whether it did.
pub fn bump_if_present(env: &Env, key: &Key) -> bool {
    if env.storage().persistent().has(key) {
        bump(env, key);
        true
    } else {
        false
    }
}

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

pub fn keepers(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get(&Key::Keepers)
        .unwrap_or(Vec::new(env))
}

pub fn tokens(env: &Env) -> Map<Address, i128> {
    env.storage()
        .instance()
        .get(&Key::Tokens)
        .unwrap_or(Map::new(env))
}

pub fn min_credit(env: &Env, token: &Address) -> Result<i128, Error> {
    tokens(env).get(token.clone()).ok_or(Error::TokenNotAllowed)
}

pub fn cursor(env: &Env) -> u128 {
    env.storage().instance().get(&Key::Cursor).unwrap_or(0)
}

pub fn paused(env: &Env) -> bool {
    env.storage().instance().get(&Key::Paused).unwrap_or(false)
}

pub fn next_sub_id(env: &Env) -> u64 {
    env.storage().instance().get(&Key::NextSubId).unwrap_or(1)
}

pub fn sub(env: &Env, id: u64) -> Option<SubAccount> {
    if id == 0 {
        return None;
    }
    let key = Key::Sub(id);
    let s = env.storage().persistent().get(&key);
    if s.is_some() {
        bump(env, &key);
    }
    s
}

pub fn set_sub(env: &Env, id: u64, s: &SubAccount) {
    let key = Key::Sub(id);
    env.storage().persistent().set(&key, s);
    bump(env, &key);
}

pub fn bal(env: &Env, id: u64, token: &Address) -> Balance {
    env.storage()
        .persistent()
        .get(&Key::Bal(id, token.clone()))
        .unwrap_or(Balance {
            free: 0,
            locked: Vec::new(env),
        })
}

pub fn set_bal(env: &Env, id: u64, token: &Address, b: &Balance) {
    let key = Key::Bal(id, token.clone());
    env.storage().persistent().set(&key, b);
    bump(env, &key);
}

pub fn claim(env: &Env, to: &Address, token: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&Key::Claim(to.clone(), token.clone()))
        .unwrap_or(0)
}

pub fn set_claim(env: &Env, to: &Address, token: &Address, amount: i128) {
    let key = Key::Claim(to.clone(), token.clone());
    if amount == 0 {
        env.storage().persistent().remove(&key);
    } else {
        env.storage().persistent().set(&key, &amount);
        bump(env, &key);
    }
}

/// Everything the vault owes for `token`: internal balances + claims.
pub fn liab(env: &Env, token: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&Key::Liab(token.clone()))
        .unwrap_or(0)
}

pub fn add_liab(env: &Env, token: &Address, delta: i128) -> Result<i128, Error> {
    let v = liab(env, token).checked_add(delta).ok_or(Error::Overflow)?;
    if v < 0 {
        return Err(Error::Overflow);
    }
    let key = Key::Liab(token.clone());
    env.storage().persistent().set(&key, &v);
    bump(env, &key);
    Ok(v)
}

pub fn spent(env: &Env, id: u64, token: &Address) -> SpendWindow {
    env.storage()
        .persistent()
        .get(&Key::Spent(id, token.clone()))
        .unwrap_or(SpendWindow { start: 0, spent: 0 })
}

pub fn set_spent(env: &Env, id: u64, token: &Address, w: &SpendWindow) {
    let key = Key::Spent(id, token.clone());
    env.storage().persistent().set(&key, w);
    bump(env, &key);
}

pub fn quarantine(env: &Env, event_id: u128) -> Option<QuarantineEntry> {
    env.storage().persistent().get(&Key::Quarantine(event_id))
}

pub fn set_quarantine(env: &Env, event_id: u128, q: &QuarantineEntry) {
    let key = Key::Quarantine(event_id);
    env.storage().persistent().set(&key, q);
    bump(env, &key);
}

pub fn remove_quarantine(env: &Env, event_id: u128) {
    env.storage()
        .persistent()
        .remove(&Key::Quarantine(event_id));
}
