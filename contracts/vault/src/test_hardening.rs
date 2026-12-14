//! D10 hardening: one test (or more) per security-pass finding.
extern crate std;

use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{storage::Persistent as _, Address as _, IssuerFlags, Ledger, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, MuxedAddress, String, Vec,
};

use crate::storage::{Key, BUMP, DAY_IN_LEDGERS, THRESHOLD};
use crate::{
    Beneficiaries, Controller, Deposit, Dest, Error, QuarantineEntry, Rule, Share, SpendPolicy,
    Split, SweepOver, Vault, VaultClient,
};

struct H {
    env: Env,
    vault: Address,
    keeper: Address,
    token: Address,
}

fn no_limits(env: &Env) -> SpendPolicy {
    SpendPolicy {
        per_tx_max: 0,
        period_max: 0,
        period_secs: 0,
        allowed_dests: Vec::new(env),
    }
}

impl H {
    /// A vault with one allow-listed asset whose issuer can claw back
    /// (AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED, like regulated USDC).
    fn new() -> H {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let admin = Address::generate(&env);
        let keeper = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
        let vault = env.register(Vault, (admin, keeper.clone()));
        let h = H {
            env,
            vault,
            keeper,
            token: sac.address(),
        };
        h.c().allow_token(&h.token, &10);
        h
    }
    fn c(&self) -> VaultClient<'_> {
        VaultClient::new(&self.env, &self.vault)
    }
    fn sac(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.env, &self.token)
    }
    fn sub(&self, rules: Vec<Rule>) -> u64 {
        self.c().register_sub(
            &Address::generate(&self.env),
            &String::from_str(&self.env, "s"),
            &Controller::Admin,
            &rules,
            &no_limits(&self.env),
        )
    }
    fn pay_w(&self, id: u64, amount: i128) {
        let payer = Address::generate(&self.env);
        self.sac().mint(&payer, &amount);
        TokenClient::new(&self.env, &self.token).transfer(
            &payer,
            MuxedAddress::new(self.vault.clone(), id),
            &amount,
        );
    }
    fn dep(&self, event_id: u128, id: u64, amount: i128) -> Deposit {
        Deposit {
            event_id,
            token: self.token.clone(),
            sub_id: id,
            amount,
        }
    }
    fn free(&self, id: u64) -> i128 {
        self.c().balance(&id, &self.token).free
    }
}

// ------------------------------------------------ F1: a clawed-back payment must not stall the queue

#[test]
fn clawed_back_payment_is_quarantined_and_the_queue_moves_on() {
    let h = H::new();
    let e = &h.env;
    let id = h.sub(Vec::new(e));
    h.pay_w(id, 100);
    // The issuer claws back 60 of it before the keeper credits it.
    h.sac().clawback(&h.vault, &60);
    h.pay_w(id, 50);
    let both = vec![e, h.dep(1, id, 100), h.dep(2, id, 50)];
    // Before the fix this error was permanent: every later payment was stuck behind event 1.
    assert_eq!(
        h.c().try_credit(&h.keeper, &both),
        Err(Ok(Error::Insolvent))
    );
    // The keeper isolates the bad payment and quarantines it with the code credit gave.
    h.c()
        .quarantine(&h.keeper, &h.dep(1, id, 100), &(Error::Insolvent as u32));
    assert_eq!(h.c().cursor(), 1);
    assert_eq!(
        h.c().quarantined(&1),
        Some(QuarantineEntry {
            token: h.token.clone(),
            sub_id: id,
            amount: 100,
            reason: 6
        })
    );
    // ...and the next payment credits normally.
    assert_eq!(h.c().credit(&h.keeper, &vec![e, h.dep(2, id, 50)]), 1);
    assert_eq!(h.free(id), 50);
    assert_eq!(h.c().liabilities(&h.token), 50);
    // The admin can credit what is really left (40), not the reported 100.
    assert_eq!(
        h.c().try_release_quarantined(&1, &101),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        h.c().try_release_quarantined(&1, &41),
        Err(Ok(Error::Insolvent))
    );
    h.c().release_quarantined(&1, &40);
    assert_eq!(h.free(id), 90);
    assert_eq!(h.c().liabilities(&h.token), 90);
    assert_eq!(h.c().slack(&h.token), 0);
    assert_eq!(h.c().quarantined(&1), None);
    assert_eq!(
        h.c().try_release_quarantined(&1, &1),
        Err(Ok(Error::NotQuarantined))
    );
}

#[test]
fn quarantine_guards() {
    let h = H::new();
    let e = &h.env;
    let id = h.sub(Vec::new(e));
    let stranger = Address::generate(e);
    assert_eq!(
        h.c().try_quarantine(&stranger, &h.dep(1, id, 5), &6),
        Err(Ok(Error::NotKeeper))
    );
    h.pay_w(id, 100);
    h.c().credit(&h.keeper, &vec![e, h.dep(5, id, 100)]);
    // Cannot quarantine something already credited or below the cursor.
    assert_eq!(
        h.c().try_quarantine(&h.keeper, &h.dep(5, id, 100), &6),
        Err(Ok(Error::Replay))
    );
    assert_eq!(
        h.c().try_quarantine(&h.keeper, &h.dep(4, id, 100), &6),
        Err(Ok(Error::Replay))
    );
    h.c().quarantine(&h.keeper, &h.dep(9, id, 77), &0);
    // A quarantined event id can't be credited later either (cursor moved past it).
    assert_eq!(
        h.c().try_credit(&h.keeper, &vec![e, h.dep(9, id, 77)]),
        Err(Ok(Error::Replay))
    );
    // Quarantine moves no tokens and changes no liabilities.
    assert_eq!(h.c().liabilities(&h.token), 100);
    h.c().drop_quarantined(&9);
    assert_eq!(h.c().quarantined(&9), None);
    assert_eq!(
        h.c().try_drop_quarantined(&9),
        Err(Ok(Error::NotQuarantined))
    );
    h.c().pause(&true);
    assert_eq!(
        h.c().try_quarantine(&h.keeper, &h.dep(10, id, 1), &6),
        Err(Ok(Error::Paused))
    );
}

#[test]
fn release_and_drop_need_the_admin() {
    let h = H::new();
    let e = &h.env;
    let id = h.sub(Vec::new(e));
    h.pay_w(id, 100);
    h.c().quarantine(&h.keeper, &h.dep(1, id, 100), &0);
    e.set_auths(&[]);
    assert!(h.c().try_release_quarantined(&1, &100).is_err());
    assert!(h.c().try_drop_quarantined(&1).is_err());
    assert!(h.c().quarantined(&1).is_some());
}

#[test]
fn quarantined_unknown_sub_releases_to_house() {
    let h = H::new();
    let e = &h.env;
    h.pay_w(77, 100);
    h.c().quarantine(&h.keeper, &h.dep(1, 77, 100), &0);
    h.c().release_quarantined(&1, &100);
    assert_eq!(h.free(crate::HOUSE), 100);
    assert_eq!(h.c().liabilities(&h.token), 100);
    let _ = e;
}

// ------------------------------------------------ F1b: frozen payout trustline never blocks a credit

#[test]
fn frozen_payout_trustline_becomes_a_claim_not_a_stall() {
    let h = H::new();
    let e = &h.env;
    let frozen = Address::generate(e);
    h.sac().set_authorized(&frozen, &false);
    let id = h.sub(vec![
        e,
        Rule::Beneficiaries(Beneficiaries {
            token: None,
            shares: vec![
                e,
                Share {
                    to: frozen.clone(),
                    bps: 2_500,
                },
            ],
        }),
    ]);
    h.pay_w(id, 1_000);
    h.pay_w(id, 1_000);
    let n = h.c().credit(
        &h.keeper,
        &vec![e, h.dep(1, id, 1_000), h.dep(2, id, 1_000)],
    );
    assert_eq!(n, 2);
    assert_eq!(h.c().claimable(&frozen, &h.token), 500);
    assert_eq!(h.free(id), 1_500);
    assert_eq!(h.c().liabilities(&h.token), 2_000);
}

#[test]
fn frozen_vault_balance_turns_payouts_into_claims() {
    let h = H::new();
    let e = &h.env;
    let to = Address::generate(e);
    let id = h.sub(vec![
        e,
        Rule::Split(Split {
            token: None,
            bps: 5_000,
            dest: Dest::External(to.clone()),
        }),
    ]);
    h.pay_w(id, 1_000);
    // The issuer freezes the vault's own balance after the payment arrived.
    h.sac().set_authorized(&h.vault, &false);
    assert_eq!(h.c().credit(&h.keeper, &vec![e, h.dep(1, id, 1_000)]), 1);
    assert_eq!(h.c().claimable(&to, &h.token), 500);
    assert_eq!(h.free(id), 500);
}

// ------------------------------------------------ F3: the vault itself is never an external destination

#[test]
fn external_destination_cannot_be_the_vault_itself() {
    let h = H::new();
    let e = &h.env;
    let me = h.vault.clone();
    let id = h.sub(Vec::new(e));
    let cases = [
        Rule::Split(Split {
            token: None,
            bps: 1_000,
            dest: Dest::External(me.clone()),
        }),
        Rule::Beneficiaries(Beneficiaries {
            token: None,
            shares: vec![
                e,
                Share {
                    to: me.clone(),
                    bps: 1_000,
                },
            ],
        }),
        Rule::SweepOver(SweepOver {
            token: None,
            threshold: 0,
            dest: me.clone(),
        }),
    ];
    for r in cases {
        assert_eq!(
            h.c().try_set_rules(&id, &vec![e, r.clone()]),
            Err(Ok(Error::BadDest))
        );
        assert_eq!(
            h.c().try_register_sub(
                &Address::generate(e),
                &String::from_str(e, "x"),
                &Controller::Admin,
                &vec![e, r],
                &no_limits(e)
            ),
            Err(Ok(Error::BadDest))
        );
    }
}

// ------------------------------------------------ F2: permissionless TTL upkeep

#[test]
fn extend_ttl_keeps_idle_entries_alive() {
    let h = H::new();
    let e = &h.env;
    let id = h.sub(Vec::new(e));
    h.pay_w(id, 100);
    h.c().credit(&h.keeper, &vec![e, h.dep(1, id, 100)]);
    let ttl = |k: &Key| e.as_contract(&h.vault, || e.storage().persistent().get_ttl(k));
    let bal = Key::Bal(id, h.token.clone());
    let sub = Key::Sub(id);
    let liab = Key::Liab(h.token.clone());
    assert_eq!(ttl(&bal), BUMP);
    // Two idle days later every entry is below the bump threshold.
    let seq = e.ledger().sequence();
    e.ledger().set_sequence_number(seq + 2 * DAY_IN_LEDGERS);
    assert!(ttl(&bal) < THRESHOLD && ttl(&sub) < THRESHOLD && ttl(&liab) < THRESHOLD);
    // Anyone may call it; unknown and house ids are ignored.
    e.set_auths(&[]);
    let n = h.c().extend_ttl(&vec![e, id, 0, 999]);
    assert_eq!(n, 3); // Liab, Sub, Bal (no house balance or spend window yet)
    assert_eq!(ttl(&bal), BUMP);
    assert_eq!(ttl(&sub), BUMP);
    assert_eq!(ttl(&liab), BUMP);
    let too_many = Vec::from_array(e, [1u64; 33]);
    assert_eq!(h.c().try_extend_ttl(&too_many), Err(Ok(Error::BadBatch)));
}

// ------------------------------------------------ reentrancy through a token callback

/// A hostile "token" that calls back into the vault from `transfer`.
#[contract]
pub struct ReenteringToken;

#[contractimpl]
impl ReenteringToken {
    pub fn arm(env: Env, vault: Address, sub_id: u64) {
        env.storage().instance().set(&symbol_short!("v"), &vault);
        env.storage().instance().set(&symbol_short!("s"), &sub_id);
    }
    pub fn balance(_env: Env, _id: Address) -> i128 {
        1_000_000_000
    }
    pub fn transfer(env: Env, _from: Address, to: MuxedAddress, amount: i128) {
        let vault: Address = env.storage().instance().get(&symbol_short!("v")).unwrap();
        let sub_id: u64 = env.storage().instance().get(&symbol_short!("s")).unwrap();
        // Try to pull the same money out again while the vault is mid-call.
        VaultClient::new(&env, &vault).withdraw(
            &sub_id,
            &env.current_contract_address(),
            &to,
            &amount,
        );
    }
}

#[test]
fn token_callbacks_cannot_reenter_the_vault() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let admin = Address::generate(&env);
    let keeper = Address::generate(&env);
    let vault = env.register(Vault, (admin, keeper.clone()));
    let evil = env.register(ReenteringToken, ());
    let c = VaultClient::new(&env, &vault);
    c.allow_token(&evil, &0);
    let owner = Address::generate(&env);
    let payee = Address::generate(&env);
    let id = c.register_sub(
        &owner,
        &String::from_str(&env, "s"),
        &Controller::Owner,
        &vec![
            &env,
            Rule::Split(Split {
                token: None,
                bps: 5_000,
                dest: Dest::External(payee.clone()),
            }),
        ],
        &no_limits(&env),
    );
    ReenteringTokenClient::new(&env, &evil).arm(&vault, &id);
    let d = Deposit {
        event_id: 1,
        token: evil.clone(),
        sub_id: id,
        amount: 1_000,
    };
    // Payout path: the re-entry is refused by the host, try_transfer sees the
    // failure, and the payout becomes a claim. Books stay balanced.
    assert_eq!(c.credit(&keeper, &vec![&env, d]), 1);
    assert_eq!(c.claimable(&payee, &evil), 500);
    assert_eq!(c.balance(&id, &evil).free, 500);
    assert_eq!(c.liabilities(&evil), 1_000);
    // Withdraw path: the vault's state is written before the transfer, and the
    // re-entering transfer aborts the whole withdrawal.
    let to = MuxedAddress::from(Address::generate(&env));
    assert!(c.try_withdraw(&id, &evil, &to, &100).is_err());
    assert_eq!(c.balance(&id, &evil).free, 500);
    assert_eq!(c.liabilities(&evil), 1_000);
}

// ------------------------------------------------ overflow: huge amounts error out, never wrap

#[test]
fn huge_amounts_error_instead_of_wrapping() {
    let h = H::new();
    let e = &h.env;
    let to = Address::generate(e);
    let id = h.sub(vec![
        e,
        Rule::Split(Split {
            token: None,
            bps: 10_000,
            dest: Dest::External(to),
        }),
    ]);
    // More than the vault holds: solvency rejects it before any math runs.
    assert_eq!(
        h.c()
            .try_credit(&h.keeper, &vec![e, h.dep(1, id, i128::MAX)]),
        Err(Ok(Error::Insolvent))
    );
    assert_eq!(crate::rules::bps_of(i128::MAX, 2), Err(Error::Overflow));
    assert_eq!(
        crate::rules::bps_of(i128::MAX / 10_000, 10_000),
        Ok(i128::MAX / 10_000)
    );
}
