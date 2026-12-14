extern crate std;

use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, MuxedAddress, String, Vec,
};

use crate::{
    rules::validate, Balance, Beneficiaries, Controller, Deposit, Dest, Error, Rule, Share,
    SpendPolicy, Split, SweepOver, TimeLock, Vault, VaultClient, HOUSE,
};

struct T {
    env: Env,
    vault: Address,
    admin: Address,
    keeper: Address,
    token: Address,
    token2: Address,
}

impl T {
    fn new() -> T {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let admin = Address::generate(&env);
        let keeper = Address::generate(&env);
        let issuer = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(issuer.clone())
            .address();
        let token2 = env.register_stellar_asset_contract_v2(issuer).address();
        let vault = env.register(Vault, (admin.clone(), keeper.clone()));
        let t = T {
            env,
            vault,
            admin,
            keeper,
            token,
            token2,
        };
        t.c().allow_token(&t.token, &10);
        t.c().allow_token(&t.token2, &0);
        t
    }
    fn c(&self) -> VaultClient<'_> {
        VaultClient::new(&self.env, &self.vault)
    }
    fn tok(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token)
    }
    fn mint(&self, to: &Address, amount: i128) {
        StellarAssetClient::new(&self.env, &self.token).mint(to, &amount);
    }
    fn policy(&self) -> SpendPolicy {
        SpendPolicy {
            per_tx_max: 0,
            period_max: 0,
            period_secs: 0,
            allowed_dests: Vec::new(&self.env),
        }
    }
    fn sub(&self, rules: Vec<Rule>) -> u64 {
        let owner = Address::generate(&self.env);
        self.c().register_sub(
            &owner,
            &String::from_str(&self.env, "sub"),
            &Controller::Admin,
            &rules,
            &self.policy(),
        )
    }
    /// A real payment to W(vault, id): the SAC transfer the keeper later sees.
    fn pay_w(&self, id: u64, amount: i128) {
        let payer = Address::generate(&self.env);
        self.mint(&payer, amount);
        let w = MuxedAddress::new(self.vault.clone(), id);
        self.tok().transfer(&payer, &w, &amount);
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
    fn locked(&self, id: u64) -> i128 {
        self.c()
            .balance(&id, &self.token)
            .locked
            .iter()
            .map(|t| t.amount)
            .sum()
    }
}

fn split(bps: u32, dest: Dest) -> Rule {
    Rule::Split(Split {
        token: None,
        bps,
        dest,
    })
}

// ---------------------------------------------------------------- setup / admin

#[test]
fn constructor_and_allow_list() {
    let t = T::new();
    let cfg = t.c().config();
    assert_eq!(cfg.admin, t.admin);
    assert_eq!(cfg.keepers, vec![&t.env, t.keeper.clone()]);
    assert_eq!(cfg.next_sub_id, 1);
    assert_eq!(cfg.cursor, 0);
    assert_eq!(cfg.tokens.len(), 2);
    assert_eq!(t.c().min_credit(&t.token), Some(10));
    for _ in 0..6 {
        let other = Address::generate(&t.env);
        t.c().allow_token(&other, &0);
    }
    let ninth = Address::generate(&t.env);
    assert_eq!(
        t.c().try_allow_token(&ninth, &0),
        Err(Ok(Error::TooManyTokens))
    );
    assert_eq!(
        t.c().try_allow_token(&t.token, &-1),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn register_sub_ids_and_label() {
    let t = T::new();
    assert_eq!(t.sub(Vec::new(&t.env)), 1);
    assert_eq!(t.sub(Vec::new(&t.env)), 2);
    let long = String::from_str(&t.env, "this label is definitely longer than 32 bytes");
    let owner = Address::generate(&t.env);
    assert_eq!(
        t.c().try_register_sub(
            &owner,
            &long,
            &Controller::Admin,
            &Vec::new(&t.env),
            &t.policy()
        ),
        Err(Ok(Error::LabelTooLong))
    );
    assert!(t.c().sub(&HOUSE).is_none());
}

#[test]
fn owner_controlled_rules_need_owner_auth() {
    let t = T::new();
    let owner = Address::generate(&t.env);
    let id = t.c().register_sub(
        &owner,
        &String::from_str(&t.env, "ama"),
        &Controller::Owner,
        &Vec::new(&t.env),
        &t.policy(),
    );
    let save = t.sub(Vec::new(&t.env));
    t.c()
        .set_rules(&id, &vec![&t.env, split(2_000, Dest::Sub(save))]);
    let auths = t.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, owner);
}

// ---------------------------------------------------------------- validation

#[test]
fn validation_rejects_bad_rules() {
    let t = T::new();
    let e = &t.env;
    let id = t.sub(Vec::new(e));
    let other = t.sub(Vec::new(e));
    let a = Address::generate(e);
    let now = e.ledger().timestamp();
    let cases: std::vec::Vec<(Vec<Rule>, Error)> = std::vec![
        (
            vec![e, split(0, Dest::External(a.clone()))],
            Error::BpsOutOfRange
        ),
        (
            vec![e, split(10_001, Dest::External(a.clone()))],
            Error::BpsOutOfRange
        ),
        (
            vec![
                e,
                split(6_000, Dest::External(a.clone())),
                split(4_001, Dest::Sub(other))
            ],
            Error::BpsSumTooHigh
        ),
        (vec![e, split(100, Dest::Sub(id))], Error::BadDest),
        (vec![e, split(100, Dest::Sub(HOUSE))], Error::BadDest),
        (vec![e, split(100, Dest::Sub(99))], Error::BadDest),
        (
            vec![
                e,
                Rule::TimeLock(TimeLock {
                    token: None,
                    bps: 100,
                    release_at: now
                })
            ],
            Error::BadReleaseTime
        ),
        (
            vec![
                e,
                Rule::TimeLock(TimeLock {
                    token: None,
                    bps: 100,
                    release_at: now + crate::rules::MAX_LOCK_SECS + 1
                })
            ],
            Error::BadReleaseTime
        ),
        (
            vec![
                e,
                Rule::SweepOver(SweepOver {
                    token: None,
                    threshold: -1,
                    dest: a.clone()
                })
            ],
            Error::BadThreshold
        ),
        (
            vec![
                e,
                Rule::Beneficiaries(Beneficiaries {
                    token: None,
                    shares: Vec::new(e)
                })
            ],
            Error::BadShares
        ),
        (
            vec![
                e,
                Rule::Split(Split {
                    token: Some(Address::generate(e)),
                    bps: 100,
                    dest: Dest::External(a.clone())
                })
            ],
            Error::TokenNotAllowed
        ),
    ];
    for (rules, err) in cases {
        assert_eq!(t.c().try_set_rules(&id, &rules), Err(Ok(err)));
    }
    let mut nine = Vec::new(e);
    for _ in 0..9 {
        nine.push_back(split(1, Dest::External(a.clone())));
    }
    assert_eq!(
        t.c().try_set_rules(&id, &nine),
        Err(Ok(Error::TooManyRules))
    );
    // 3 x 6 beneficiary legs = 18 > MAX_ROUTES
    let mut shares = Vec::new(e);
    for _ in 0..6 {
        shares.push_back(Share {
            to: a.clone(),
            bps: 100,
        });
    }
    let ben = Rule::Beneficiaries(Beneficiaries {
        token: None,
        shares,
    });
    assert_eq!(
        t.c()
            .try_set_rules(&id, &vec![e, ben.clone(), ben.clone(), ben]),
        Err(Ok(Error::TooManyRoutes))
    );
}

#[test]
fn bps_sums_are_per_token_with_wildcards() {
    let t = T::new();
    let e = &t.env;
    let id = t.sub(Vec::new(e));
    let a = Address::generate(e);
    let for_token = |tok: &Address, bps| {
        Rule::Split(Split {
            token: Some(tok.clone()),
            bps,
            dest: Dest::External(a.clone()),
        })
    };
    // 60% of token + 60% of token2: fine, they never apply together.
    t.c().set_rules(
        &id,
        &vec![e, for_token(&t.token, 6_000), for_token(&t.token2, 6_000)],
    );
    // + a 50% wildcard: token would get 110%.
    assert_eq!(
        t.c().try_set_rules(
            &id,
            &vec![
                e,
                for_token(&t.token, 6_000),
                split(5_000, Dest::External(a.clone()))
            ]
        ),
        Err(Ok(Error::BpsSumTooHigh))
    );
    // exactly 100% is allowed
    t.c().set_rules(
        &id,
        &vec![
            e,
            for_token(&t.token, 5_000),
            split(5_000, Dest::External(a.clone())),
        ],
    );
}

// ---------------------------------------------------------------- engine

#[test]
fn split_beneficiaries_lock_and_sweep() {
    let t = T::new();
    let e = &t.env;
    let save = t.sub(Vec::new(e));
    let (b1, b2, cold) = (
        Address::generate(e),
        Address::generate(e),
        Address::generate(e),
    );
    let release = e.ledger().timestamp() + 86_400;
    let id = t.sub(vec![
        e,
        split(2_000, Dest::Sub(save)),
        Rule::Beneficiaries(Beneficiaries {
            token: None,
            shares: vec![
                e,
                Share {
                    to: b1.clone(),
                    bps: 1_000,
                },
                Share {
                    to: b2.clone(),
                    bps: 500,
                },
            ],
        }),
        Rule::TimeLock(TimeLock {
            token: None,
            bps: 5_000,
            release_at: release,
        }),
        Rule::SweepOver(SweepOver {
            token: None,
            threshold: 100,
            dest: cold.clone(),
        }),
    ]);
    t.pay_w(id, 1_001);
    assert_eq!(t.c().credit(&t.keeper, &vec![e, t.dep(7, id, 1_001)]), 1);
    // splits: 20% = 200 -> save, 10% = 100 -> b1, 5% = 50 -> b2; remaining 651
    assert_eq!(t.free(save), 200);
    assert_eq!(t.tok().balance(&b1), 100);
    assert_eq!(t.tok().balance(&b2), 50);
    // lock 50% of 651 = 325; free 326 -> sweep 226 over the 100 threshold
    assert_eq!(t.locked(id), 325);
    assert_eq!(t.free(id), 100);
    assert_eq!(t.tok().balance(&cold), 226);
    // conservation + liabilities
    assert_eq!(200 + 100 + 50 + 325 + 100 + 226, 1_001);
    assert_eq!(t.c().liabilities(&t.token), 200 + 325 + 100);
    assert_eq!(t.c().slack(&t.token), 0);
    assert_eq!(t.c().cursor(), 7);
    // the lock matures
    e.ledger().set_timestamp(release);
    assert_eq!(t.c().balance(&id, &t.token).free, 425);
}

#[test]
fn failed_payout_becomes_claim() {
    let t = T::new();
    let env = t.env.clone();
    let e = &env;
    // A fresh asset whose issuer can revoke authorization (AUTH_REVOCABLE).
    let sac = e.register_stellar_asset_contract_v2(Address::generate(e));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let t = T {
        token: sac.address(),
        ..t
    };
    t.c().allow_token(&t.token, &0);
    let blocked = Address::generate(e);
    // Make the beneficiary unable to receive: deauthorize it on the asset.
    StellarAssetClient::new(e, &t.token).set_authorized(&blocked, &false);
    let id = t.sub(vec![e, split(5_000, Dest::External(blocked.clone()))]);
    t.pay_w(id, 1_000);
    t.c().credit(&t.keeper, &vec![e, t.dep(1, id, 1_000)]);
    assert_eq!(t.free(id), 500);
    assert_eq!(t.c().claimable(&blocked, &t.token), 500);
    assert_eq!(t.c().liabilities(&t.token), 1_000);
    StellarAssetClient::new(e, &t.token).set_authorized(&blocked, &true);
    assert_eq!(t.c().claim(&blocked, &t.token), 500);
    assert_eq!(t.tok().balance(&blocked), 500);
    assert_eq!(t.c().liabilities(&t.token), 500);
    assert_eq!(
        t.c().try_claim(&blocked, &t.token),
        Err(Ok(Error::NothingToClaim))
    );
}

#[test]
fn applied_summary_adds_up() {
    let t = T::new();
    let e = &t.env;
    let save = t.sub(Vec::new(e));
    let ben = Address::generate(e);
    let cold = Address::generate(e);
    let rules = vec![
        e,
        split(2_000, Dest::Sub(save)),
        Rule::Beneficiaries(Beneficiaries {
            token: None,
            shares: vec![
                e,
                Share {
                    to: ben,
                    bps: 1_500,
                },
            ],
        }),
        Rule::TimeLock(TimeLock {
            token: None,
            bps: 3_000,
            release_at: e.ledger().timestamp() + 10,
        }),
        Rule::SweepOver(SweepOver {
            token: None,
            threshold: 40,
            dest: cold,
        }),
    ];
    let id = t.sub(rules.clone());
    for (i, amount) in [1_000i128, 333, 7_777].into_iter().enumerate() {
        t.pay_w(id, amount);
        let a = e.as_contract(&t.vault, || {
            crate::rules::apply_deposit(e, id, &rules, &t.token, amount).unwrap()
        });
        assert_eq!(
            a.to_subs + a.paid_out + a.to_claims + a.locked + a.kept,
            amount,
            "deposit {i}"
        );
    }
}

// ---------------------------------------------------------------- credit (keeper path)

#[test]
fn credit_guards() {
    let t = T::new();
    let e = &t.env;
    let id = t.sub(Vec::new(e));
    let stranger = Address::generate(e);
    assert_eq!(
        t.c().try_credit(&stranger, &vec![e, t.dep(1, id, 50)]),
        Err(Ok(Error::NotKeeper))
    );
    assert_eq!(
        t.c().try_credit(&t.keeper, &Vec::new(e)),
        Err(Ok(Error::BadBatch))
    );
    // nothing arrived yet: insolvent
    assert_eq!(
        t.c().try_credit(&t.keeper, &vec![e, t.dep(1, id, 50)]),
        Err(Ok(Error::Insolvent))
    );
    t.pay_w(id, 50);
    assert_eq!(t.c().credit(&t.keeper, &vec![e, t.dep(5, id, 50)]), 1);
    // replays and out-of-order ids are rejected
    t.pay_w(id, 50);
    assert_eq!(
        t.c().try_credit(&t.keeper, &vec![e, t.dep(5, id, 50)]),
        Err(Ok(Error::Replay))
    );
    assert_eq!(
        t.c().try_credit(&t.keeper, &vec![e, t.dep(4, id, 50)]),
        Err(Ok(Error::Replay))
    );
    // can't credit the same arrival twice under a new id either: solvency
    t.c().credit(&t.keeper, &vec![e, t.dep(6, id, 50)]);
    assert_eq!(
        t.c().try_credit(&t.keeper, &vec![e, t.dep(7, id, 50)]),
        Err(Ok(Error::Insolvent))
    );
    t.c().pause(&true);
    assert_eq!(
        t.c().try_credit(&t.keeper, &vec![e, t.dep(8, id, 50)]),
        Err(Ok(Error::Paused))
    );
}

#[test]
fn dust_is_skipped_and_unknown_goes_to_house() {
    let t = T::new();
    let e = &t.env;
    t.pay_w(42, 9); // below min_credit 10
    t.pay_w(42, 300); // sub 42 doesn't exist
    let n = t
        .c()
        .credit(&t.keeper, &vec![e, t.dep(1, 42, 9), t.dep(2, 42, 300)]);
    assert_eq!(n, 1);
    assert_eq!(t.c().cursor(), 2);
    assert_eq!(t.free(HOUSE), 300);
    assert_eq!(t.c().slack(&t.token), 9);
    // admin can take only slack
    let to = Address::generate(e);
    assert_eq!(
        t.c().try_claim_slack(&t.token, &to, &10),
        Err(Ok(Error::ExceedsSlack))
    );
    t.c().claim_slack(&t.token, &to, &9);
    assert_eq!(t.tok().balance(&to), 9);
}

// ---------------------------------------------------------------- deposit (atomic path)

#[test]
fn atomic_deposit_runs_rules() {
    let t = T::new();
    let e = &t.env;
    let save = t.sub(Vec::new(e));
    let id = t.sub(vec![e, split(2_500, Dest::Sub(save))]);
    let from = Address::generate(e);
    t.mint(&from, 1_000);
    let w = MuxedAddress::new(t.vault.clone(), id);
    t.c().deposit(&from, &t.token, &w, &1_000);
    assert_eq!(t.free(save), 250);
    assert_eq!(t.free(id), 750);
    assert_eq!(
        t.c().cursor(),
        0,
        "atomic deposits don't move the keeper cursor"
    );
    assert_eq!(t.c().slack(&t.token), 0);
}

#[test]
fn atomic_deposit_guards() {
    let t = T::new();
    let e = &t.env;
    let id = t.sub(Vec::new(e));
    let from = Address::generate(e);
    t.mint(&from, 1_000);
    let plain = MuxedAddress::from(t.vault.clone());
    assert_eq!(
        t.c().try_deposit(&from, &t.token, &plain, &100),
        Err(Ok(Error::NotMuxed))
    );
    let elsewhere = MuxedAddress::new(Address::generate(e), id);
    assert_eq!(
        t.c().try_deposit(&from, &t.token, &elsewhere, &100),
        Err(Ok(Error::NotMuxed))
    );
    let unknown = MuxedAddress::new(t.vault.clone(), 77);
    assert_eq!(
        t.c().try_deposit(&from, &t.token, &unknown, &100),
        Err(Ok(Error::UnknownSub))
    );
    let w = MuxedAddress::new(t.vault.clone(), id);
    assert_eq!(
        t.c().try_deposit(&from, &t.token, &w, &5),
        Err(Ok(Error::BelowMinimum))
    );
    assert_eq!(
        t.c().try_deposit(&from, &t.token, &w, &0),
        Err(Ok(Error::InvalidAmount))
    );
    let not_allowed = Address::generate(e);
    assert_eq!(
        t.c().try_deposit(&from, &not_allowed, &w, &100),
        Err(Ok(Error::TokenNotAllowed))
    );
}

// ---------------------------------------------------------------- properties

#[derive(Debug, Clone)]
struct RuleSpec {
    split_save: u32,
    shares: std::vec::Vec<u32>,
    lock: u32,
    sweep: Option<i128>,
}

fn rule_spec() -> impl Strategy<Value = RuleSpec> {
    (
        0u32..=4_000,
        proptest::collection::vec(1u32..=2_000, 0..=3),
        0u32..=10_000,
        proptest::option::of(0i128..5_000),
    )
        .prop_map(|(split_save, shares, lock, sweep)| RuleSpec {
            split_save,
            shares,
            lock,
            sweep,
        })
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 96, ..ProptestConfig::default() })]

    /// Every unit of every deposit ends up somewhere: internal balances,
    /// external recipients or claims. Liabilities equal internal + claims and
    /// never exceed what the vault holds.
    #[test]
    fn conservation(spec in rule_spec(), amounts in proptest::collection::vec(10i128..1_000_000_000_000, 1..=4)) {
        let t = T::new();
        let e = &t.env;
        let save = t.sub(Vec::new(e));
        let bens: std::vec::Vec<Address> = spec.shares.iter().map(|_| Address::generate(e)).collect();
        let cold = Address::generate(e);
        let mut rules = Vec::new(e);
        if spec.split_save > 0 { rules.push_back(split(spec.split_save, Dest::Sub(save))); }
        if !spec.shares.is_empty() {
            let mut shares = Vec::new(e);
            for (b, bps) in bens.iter().zip(spec.shares.iter()) { shares.push_back(Share { to: b.clone(), bps: *bps }); }
            rules.push_back(Rule::Beneficiaries(Beneficiaries { token: None, shares }));
        }
        if spec.lock > 0 {
            rules.push_back(Rule::TimeLock(TimeLock { token: None, bps: spec.lock, release_at: e.ledger().timestamp() + 1_000 }));
        }
        if let Some(th) = spec.sweep {
            rules.push_back(Rule::SweepOver(SweepOver { token: None, threshold: th, dest: cold.clone() }));
        }
        let id = t.sub(rules);
        let mut total = 0i128;
        let mut batch = Vec::new(e);
        for (i, a) in amounts.iter().enumerate() {
            t.pay_w(id, *a);
            batch.push_back(t.dep(i as u128 + 1, id, *a));
            total += a;
        }
        t.c().credit(&t.keeper, &batch);
        let internal = |sub: u64| { let b: Balance = t.c().balance(&sub, &t.token); b.free + b.locked.iter().map(|x| x.amount).sum::<i128>() };
        let external: i128 = bens.iter().map(|b| t.tok().balance(b)).sum::<i128>() + t.tok().balance(&cold);
        let inside = internal(id) + internal(save);
        prop_assert_eq!(inside + external, total);
        prop_assert_eq!(t.c().liabilities(&t.token), inside);
        prop_assert_eq!(t.tok().balance(&t.vault), inside);
        prop_assert!(t.free(id) >= 0 && t.locked(id) >= 0);
    }

    /// set_rules accepts a split set iff each bps is in 1..=10_000 and the
    /// wildcard + per-token sums stay within 10_000.
    #[test]
    fn bps_bounds(any in proptest::collection::vec(0u32..=6_000, 0..=3), tok in proptest::collection::vec(0u32..=6_000, 0..=3)) {
        let t = T::new();
        let e = &t.env;
        let id = t.sub(Vec::new(e));
        let a = Address::generate(e);
        let mut rules = Vec::new(e);
        for b in &any { rules.push_back(split(*b, Dest::External(a.clone()))); }
        for b in &tok { rules.push_back(Rule::Split(Split { token: Some(t.token.clone()), bps: *b, dest: Dest::External(a.clone()) })); }
        let each_ok = any.iter().chain(tok.iter()).all(|b| (1..=10_000).contains(b));
        let sum_any: u32 = any.iter().sum();
        let sum_tok: u32 = sum_any + tok.iter().sum::<u32>();
        let expected_ok = each_ok && sum_any <= 10_000 && (tok.is_empty() || sum_tok <= 10_000);
        let got = t.env.as_contract(&t.vault, || validate(&t.env, id, &rules));
        prop_assert_eq!(got.is_ok(), expected_ok, "{:?}", got);
        if !each_ok { prop_assert_eq!(got, Err(Error::BpsOutOfRange)); }
    }

    /// floor(amount * bps / 10_000) never exceeds the amount.
    #[test]
    fn bps_of_bounded(amount in 0i128..i128::MAX / 10_000, bps in 0u32..=10_000) {
        let x = crate::rules::bps_of(amount, bps).unwrap();
        prop_assert!(x >= 0 && x <= amount);
    }
}
