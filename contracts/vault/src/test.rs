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

// ---------------------------------------------------------------- D4: withdraw + policy

impl T {
    fn owned_sub(&self, controller: Controller, policy: SpendPolicy) -> (u64, Address) {
        let owner = Address::generate(&self.env);
        let id = self.c().register_sub(
            &owner,
            &String::from_str(&self.env, "owned"),
            &controller,
            &Vec::new(&self.env),
            &policy,
        );
        (id, owner)
    }
    fn fund(&self, id: u64, amount: i128) {
        let n = self.c().cursor() + 1;
        self.pay_w(id, amount);
        self.c()
            .credit(&self.keeper, &vec![&self.env, self.dep(n, id, amount)]);
    }
    fn pol(
        &self,
        per_tx: i128,
        period_max: i128,
        period_secs: u64,
        dests: &[Address],
    ) -> SpendPolicy {
        let mut d = Vec::new(&self.env);
        for a in dests {
            d.push_back(a.clone());
        }
        SpendPolicy {
            per_tx_max: per_tx,
            period_max,
            period_secs,
            allowed_dests: d,
        }
    }
}

fn mx(a: &Address) -> MuxedAddress {
    MuxedAddress::from(a.clone())
}

#[test]
fn withdraw_needs_owner_and_moves_free_balance() {
    let t = T::new();
    let (id, owner) = t.owned_sub(Controller::Admin, t.policy());
    t.fund(id, 1_000);
    let to = Address::generate(&t.env);
    assert_eq!(t.c().withdraw(&id, &t.token, mx(&to), &400), 600);
    let auths = t.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, owner);
    assert_eq!(t.tok().balance(&to), 400);
    assert_eq!(t.free(id), 600);
    assert_eq!(t.c().liabilities(&t.token), 600);
    assert_eq!(t.tok().balance(&t.vault), 600);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&to), &601),
        Err(Ok(Error::InsufficientFunds))
    );
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&to), &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&t.vault), &1),
        Err(Ok(Error::BadDest))
    );
    assert_eq!(
        t.c().try_withdraw(&99, &t.token, mx(&to), &1),
        Err(Ok(Error::UnknownSub))
    );
}

#[test]
fn withdraw_without_owner_auth_fails() {
    let t = T::new();
    let (id, _owner) = t.owned_sub(Controller::Admin, t.policy());
    t.fund(id, 1_000);
    t.env.set_auths(&[]);
    let to = Address::generate(&t.env);
    assert!(t.c().try_withdraw(&id, &t.token, mx(&to), &1).is_err());
    assert_eq!(t.free(id), 1_000);
}

#[test]
fn withdraw_to_muxed_destination() {
    let t = T::new();
    let (id, _) = t.owned_sub(Controller::Admin, t.policy());
    t.fund(id, 1_000);
    let exchange = Address::generate(&t.env);
    let m = MuxedAddress::new(exchange.clone(), 77);
    t.c().withdraw(&id, &t.token, &m, &250);
    assert_eq!(t.tok().balance(&exchange), 250);
}

#[test]
fn locked_tranches_cannot_be_withdrawn_until_mature() {
    let t = T::new();
    let (id, _) = t.owned_sub(Controller::Admin, t.policy());
    let release = t.env.ledger().timestamp() + 100;
    t.c().set_rules(
        &id,
        &vec![
            &t.env,
            Rule::TimeLock(TimeLock {
                token: None,
                bps: 5_000,
                release_at: release,
            }),
        ],
    );
    t.fund(id, 1_000);
    let to = Address::generate(&t.env);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&to), &501),
        Err(Ok(Error::InsufficientFunds))
    );
    t.c().withdraw(&id, &t.token, mx(&to), &500);
    t.env.ledger().set_timestamp(release);
    t.c().withdraw(&id, &t.token, mx(&to), &500);
    assert_eq!(t.tok().balance(&to), 1_000);
    assert_eq!(t.c().liabilities(&t.token), 0);
}

#[test]
fn frozen_sub_cannot_withdraw_but_pause_does_not_block() {
    let t = T::new();
    let (id, _) = t.owned_sub(Controller::Admin, t.policy());
    t.fund(id, 1_000);
    let to = Address::generate(&t.env);
    t.c().pause(&true);
    t.c().withdraw(&id, &t.token, mx(&to), &100);
    t.c().pause(&false);
    t.c().freeze_sub(&id, &true);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&to), &100),
        Err(Ok(Error::Frozen))
    );
    t.c().freeze_sub(&id, &false);
    t.c().withdraw(&id, &t.token, mx(&to), &100);
}

#[test]
fn policy_per_tx_period_and_dests_are_enforced() {
    let t = T::new();
    let ok = Address::generate(&t.env);
    let bad = Address::generate(&t.env);
    let (id, _) = t.owned_sub(
        Controller::Admin,
        t.pol(300, 500, 3_600, core::slice::from_ref(&ok)),
    );
    t.fund(id, 10_000);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&ok), &301),
        Err(Ok(Error::ExceedsPerTx))
    );
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&bad), &10),
        Err(Ok(Error::DestNotAllowed))
    );
    // a muxed address of an allowed destination is allowed
    t.c()
        .withdraw(&id, &t.token, MuxedAddress::new(ok.clone(), 5), &300);
    t.c().withdraw(&id, &t.token, mx(&ok), &200);
    assert_eq!(t.c().spent(&id, &t.token).spent, 500);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&ok), &1),
        Err(Ok(Error::ExceedsPeriod))
    );
    // a failed attempt does not count towards the window
    let start = t.env.ledger().timestamp();
    t.env.ledger().set_timestamp(start + 3_599);
    assert_eq!(
        t.c().try_withdraw(&id, &t.token, mx(&ok), &1),
        Err(Ok(Error::ExceedsPeriod))
    );
    t.env.ledger().set_timestamp(start + 3_600);
    assert_eq!(t.c().spent(&id, &t.token).spent, 0);
    t.c().withdraw(&id, &t.token, mx(&ok), &300);
    assert_eq!(t.tok().balance(&ok), 800);
    assert_eq!(t.free(id), 9_200);
}

#[test]
fn owner_may_tighten_alone_but_loosening_needs_admin() {
    let t = T::new();
    let d1 = Address::generate(&t.env);
    let d2 = Address::generate(&t.env);
    let start = t.pol(1_000, 5_000, 3_600, &[d1.clone(), d2.clone()]);
    let (id, owner) = t.owned_sub(Controller::Owner, start);
    // tighter: lower caps, longer window, fewer destinations -> owner only
    t.c()
        .set_policy(&id, &t.pol(500, 4_000, 7_200, core::slice::from_ref(&d1)));
    let a = t.env.auths();
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].0, owner);
    // looser -> owner AND admin
    t.c()
        .set_policy(&id, &t.pol(0, 4_000, 7_200, core::slice::from_ref(&d1)));
    let a: std::vec::Vec<Address> = t.env.auths().into_iter().map(|x| x.0).collect();
    assert_eq!(a.len(), 2);
    assert!(a.contains(&owner) && a.contains(&t.admin));
    // admin-controlled sub: admin only
    let (id2, _) = t.owned_sub(Controller::Admin, t.policy());
    t.c().set_policy(&id2, &t.pol(10, 0, 0, &[]));
    let a = t.env.auths();
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].0, t.admin);
    assert_eq!(
        t.c().try_set_policy(&id2, &t.pol(-1, 0, 0, &[])),
        Err(Ok(Error::BadPolicy))
    );
}

#[test]
fn owner_alone_cannot_loosen() {
    let t = T::new();
    let (id, owner) = t.owned_sub(Controller::Owner, t.pol(100, 0, 0, &[]));
    let looser = t.pol(200, 0, 0, &[]);
    // Only the owner signs: the admin's require_auth fails.
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
    use soroban_sdk::IntoVal;
    t.env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &t.vault,
            fn_name: "set_policy",
            args: (id, looser.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(t.c().try_set_policy(&id, &looser).is_err());
    let tighter = t.pol(50, 0, 0, &[]);
    t.env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &t.vault,
            fn_name: "set_policy",
            args: (id, tighter.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.c().set_policy(&id, &tighter);
    assert_eq!(t.c().sub(&id).unwrap().policy.per_tx_max, 50);
}

#[test]
fn tighten_relation_cases() {
    use crate::rules::policy_tightens as tt;
    let t = T::new();
    let a = Address::generate(&t.env);
    let b = Address::generate(&t.env);
    let p = |x: i128, m: i128, s: u64, d: &[Address]| t.pol(x, m, s, d);
    assert!(tt(&p(0, 0, 0, &[]), &p(0, 0, 0, &[])));
    assert!(tt(&p(5, 0, 0, &[]), &p(0, 0, 0, &[])));
    assert!(!tt(&p(0, 0, 0, &[]), &p(5, 0, 0, &[])));
    assert!(!tt(&p(6, 0, 0, &[]), &p(5, 0, 0, &[])));
    assert!(tt(&p(0, 10, 60, &[]), &p(0, 0, 0, &[])));
    assert!(!tt(&p(0, 10, 59, &[]), &p(0, 10, 60, &[])));
    assert!(!tt(&p(0, 11, 60, &[]), &p(0, 10, 60, &[])));
    assert!(!tt(&p(0, 0, 0, &[]), &p(0, 10, 60, &[])));
    assert!(tt(
        &p(0, 0, 0, core::slice::from_ref(&a)),
        &p(0, 0, 0, &[a.clone(), b.clone()])
    ));
    assert!(!tt(
        &p(0, 0, 0, &[]),
        &p(0, 0, 0, core::slice::from_ref(&a))
    ));
    assert!(!tt(
        &p(0, 0, 0, core::slice::from_ref(&b)),
        &p(0, 0, 0, core::slice::from_ref(&a))
    ));
}

#[test]
fn admin_assigns_house_funds_and_rules_run() {
    let t = T::new();
    let save = t.sub(Vec::new(&t.env));
    let id = t.sub(vec![&t.env, split(5_000, Dest::Sub(save))]);
    // a payment to an id that does not exist lands in the house account
    t.pay_w(42, 1_000);
    t.c().credit(&t.keeper, &vec![&t.env, t.dep(1, 42, 1_000)]);
    assert_eq!(t.free(HOUSE), 1_000);
    assert_eq!(
        t.c().try_assign_house(&t.token, &id, &1_001),
        Err(Ok(Error::InsufficientFunds))
    );
    assert_eq!(
        t.c().try_assign_house(&t.token, &77, &1),
        Err(Ok(Error::UnknownSub))
    );
    t.c().assign_house(&t.token, &id, &600);
    let a = t.env.auths();
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].0, t.admin);
    assert_eq!(t.free(HOUSE), 400);
    assert_eq!(t.free(id), 300);
    assert_eq!(t.free(save), 300);
    assert_eq!(t.c().liabilities(&t.token), 1_000);
    assert_eq!(t.c().slack(&t.token), 0);
}

#[test]
fn assign_house_needs_admin() {
    let t = T::new();
    let id = t.sub(Vec::new(&t.env));
    t.pay_w(42, 1_000);
    t.c().credit(&t.keeper, &vec![&t.env, t.dep(1, 42, 1_000)]);
    t.env.set_auths(&[]);
    assert!(t.c().try_assign_house(&t.token, &id, &100).is_err());
    assert_eq!(t.free(HOUSE), 1_000);
}

fn policy_strategy() -> impl Strategy<Value = (i128, i128, u64, u8)> {
    (
        prop_oneof![Just(0i128), 1i128..1_000],
        prop_oneof![Just(0i128), 1i128..10_000],
        1u64..10_000,
        0u8..8,
    )
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]

    /// Tightening is reflexive and transitive, and a tighter policy never
    /// lets through a withdrawal the older one refused.
    #[test]
    fn tighten_is_a_preorder(a in policy_strategy(), b in policy_strategy(), c in policy_strategy(), amt in 1i128..2_000) {
        let t = T::new();
        let pool: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(&t.env)).collect();
        let mk = |(x, m, s, mask): (i128, i128, u64, u8)| {
            let d: std::vec::Vec<Address> = pool.iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, a)| a.clone()).collect();
            t.pol(x, m, s, &d)
        };
        let (pa, pb, pc) = (mk(a), mk(b), mk(c));
        use crate::rules::policy_tightens as tt;
        prop_assert!(tt(&pa, &pa));
        if tt(&pa, &pb) && tt(&pb, &pc) { prop_assert!(tt(&pa, &pc)); }
        if tt(&pa, &pb) {
            let allows = |p: &SpendPolicy, dest: &Address| (p.per_tx_max == 0 || amt <= p.per_tx_max)
                && (p.period_max == 0 || amt <= p.period_max)
                && (p.allowed_dests.is_empty() || p.allowed_dests.contains(dest));
            for d in &pool { if allows(&pa, d) { prop_assert!(allows(&pb, d)); } }
        }
    }

    /// Deposits, withdrawals and house assignments keep the books exact:
    /// liabilities == sum of internal balances == the vault's token balance.
    #[test]
    fn withdraw_conservation(ops in proptest::collection::vec((0u8..3, 10i128..100_000), 1..12)) {
        let t = T::new();
        let save = t.sub(Vec::new(&t.env));
        let (id, _) = t.owned_sub(Controller::Admin, t.policy());
        t.c().set_rules(&id, &vec![&t.env, split(3_333, Dest::Sub(save))]);
        let out = Address::generate(&t.env);
        let mut paid_in = 0i128;
        for (kind, amt) in ops {
            match kind {
                0 => { t.fund(id, amt); paid_in += amt; }
                1 => { let f = t.free(id); if f > 0 { t.c().withdraw(&id, &t.token, mx(&out), &(amt.min(f))); } }
                _ => {
                    let n = t.c().cursor() + 1;
                    t.pay_w(9_999, amt);
                    t.c().credit(&t.keeper, &vec![&t.env, t.dep(n, 9_999, amt)]);
                    paid_in += amt;
                    t.c().assign_house(&t.token, &id, &(amt / 2 + 1));
                }
            }
            let inside = t.free(id) + t.free(save) + t.free(HOUSE);
            prop_assert_eq!(t.c().liabilities(&t.token), inside);
            prop_assert_eq!(t.tok().balance(&t.vault), inside);
            prop_assert_eq!(inside + t.tok().balance(&out), paid_in);
        }
    }
}

#[test]
fn zero_amount_events_are_skipped_not_fatal() {
    let t = T::new();
    let id = t.sub(Vec::new(&t.env));
    t.pay_w(id, 500);
    let zero = Deposit {
        event_id: 1,
        token: t.token2.clone(),
        sub_id: id,
        amount: 0,
    };
    let n = t
        .c()
        .credit(&t.keeper, &vec![&t.env, zero, t.dep(2, id, 500)]);
    assert_eq!(n, 1);
    assert_eq!(t.c().cursor(), 2);
    assert_eq!(t.free(id), 500);
}

// ---------------------------------------------------------------- golden vectors for the TS rule preview
// Deterministic scenarios run through the real engine. The output is committed
// at golden/preview-vectors.json; packages/sdk/test/preview.test.ts replays the
// same scenarios through previewDeposit() and must match to the unit.
// Regenerate with: GOLDEN_WRITE=1 cargo test -p doorbell-vault golden

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.next() % 100 < pct
    }
}

fn tok_json(t: &Option<u8>) -> std::string::String {
    match t {
        None => "null".into(),
        Some(0) => "\"A\"".into(),
        Some(_) => "\"B\"".into(),
    }
}

#[test]
#[allow(
    clippy::write_with_newline,
    clippy::explicit_counter_loop,
    clippy::needless_borrows_for_generic_args
)]
fn golden_preview_vectors() {
    use std::fmt::Write as _;
    let mut rng = Lcg(0x9E37_79B9_7F4A_7C15);
    let mut out = std::string::String::from("{\n  \"source\": \"contracts/vault/src/test.rs golden_preview_vectors (real engine)\",\n  \"scenarios\": [\n");
    let n = 48;
    for s in 0..n {
        let t = T::new();
        let e = &t.env;
        let toks = [t.token.clone(), t.token2.clone()];
        let save = t.sub(Vec::new(e));
        let ext: std::vec::Vec<Address> = (0..4).map(|_| Address::generate(e)).collect();
        let start = e.ledger().timestamp();
        let pick_tok = |r: &mut Lcg| -> Option<u8> {
            match r.range(0, 3) {
                0 | 1 => None,
                2 => Some(0),
                _ => Some(1),
            }
        };
        let mut rules = Vec::new(e);
        let mut rj: std::vec::Vec<std::string::String> = std::vec::Vec::new();
        if rng.chance(70) {
            let tk = pick_tok(&mut rng);
            let bps = rng.range(1, 4_000) as u32;
            let to_sub = rng.chance(60);
            let dest = if to_sub {
                Dest::Sub(save)
            } else {
                Dest::External(ext[1].clone())
            };
            rules.push_back(Rule::Split(Split {
                token: tk.map(|i| toks[i as usize].clone()),
                bps,
                dest,
            }));
            rj.push(std::format!(
                "{{\"kind\":\"split\",\"token\":{},\"bps\":{},\"dest\":{}}}",
                tok_json(&tk),
                bps,
                if to_sub {
                    "{\"sub\":\"save\"}".into()
                } else {
                    std::string::String::from("{\"external\":\"X1\"}")
                }
            ));
        }
        if rng.chance(60) {
            let tk = pick_tok(&mut rng);
            let k = rng.range(1, 3);
            let mut shares = Vec::new(e);
            let mut sj: std::vec::Vec<std::string::String> = std::vec::Vec::new();
            for i in 0..k {
                let bps = rng.range(1, 1_500) as u32;
                shares.push_back(Share {
                    to: ext[(2 + i as usize) % 4].clone(),
                    bps,
                });
                sj.push(std::format!(
                    "{{\"to\":\"X{}\",\"bps\":{}}}",
                    (2 + i) % 4,
                    bps
                ));
            }
            rules.push_back(Rule::Beneficiaries(Beneficiaries {
                token: tk.map(|i| toks[i as usize].clone()),
                shares,
            }));
            rj.push(std::format!(
                "{{\"kind\":\"beneficiaries\",\"token\":{},\"shares\":[{}]}}",
                tok_json(&tk),
                sj.join(",")
            ));
        }
        let locks = if rng.chance(60) { rng.range(1, 2) } else { 0 };
        for _ in 0..locks {
            let tk = pick_tok(&mut rng);
            let bps = rng.range(1, 10_000) as u32;
            let rel = start + rng.range(10, 5_000);
            rules.push_back(Rule::TimeLock(TimeLock {
                token: tk.map(|i| toks[i as usize].clone()),
                bps,
                release_at: rel,
            }));
            rj.push(std::format!(
                "{{\"kind\":\"timeLock\",\"token\":{},\"bps\":{},\"releaseAt\":\"{}\"}}",
                tok_json(&tk),
                bps,
                rel
            ));
        }
        if rng.chance(50) {
            let tk = pick_tok(&mut rng);
            let th = if rng.chance(20) {
                0
            } else {
                rng.range(1, 2_000_000) as i128
            };
            rules.push_back(Rule::SweepOver(SweepOver {
                token: tk.map(|i| toks[i as usize].clone()),
                threshold: th,
                dest: ext[0].clone(),
            }));
            rj.push(std::format!(
                "{{\"kind\":\"sweepOver\",\"token\":{},\"threshold\":\"{}\",\"dest\":\"X0\"}}",
                tok_json(&tk),
                th
            ));
        }
        let id = t.sub(rules);
        let _ = write!(
            out,
            "    {{\"name\":\"s{}\",\"start\":\"{}\",\"rules\":[{}],\"steps\":[\n",
            s,
            start,
            rj.join(",")
        );
        let steps = rng.range(1, 6);
        let mut now = start;
        let mut ev = 0u128;
        for k in 0..steps {
            now += rng.range(0, 2_500);
            e.ledger().set_timestamp(now);
            let ti = if rng.chance(70) { 0usize } else { 1usize };
            let amount: i128 = if rng.chance(25) {
                rng.range(10, 999) as i128
            } else {
                rng.range(1_000, 10_000_000) as i128
            };
            ev += 1;
            let token = toks[ti].clone();
            let payer = Address::generate(e);
            StellarAssetClient::new(e, &token).mint(&payer, &amount);
            TokenClient::new(e, &token).transfer(
                &payer,
                &MuxedAddress::new(t.vault.clone(), id),
                &amount,
            );
            let before_save = t.c().balance(&save, &token).free;
            let ext_before: std::vec::Vec<i128> = ext
                .iter()
                .map(|a| TokenClient::new(e, &token).balance(a))
                .collect();
            t.c().credit(
                &t.keeper,
                &vec![
                    e,
                    Deposit {
                        event_id: ev,
                        token: token.clone(),
                        sub_id: id,
                        amount,
                    },
                ],
            );
            // raw stored balance (not the view, which pre-releases matured tranches)
            let b: Balance = e.as_contract(&t.vault, || crate::storage::bal(e, id, &token));
            let save_delta = t.c().balance(&save, &token).free - before_save;
            let ext_delta: std::vec::Vec<std::string::String> = ext
                .iter()
                .zip(ext_before.iter())
                .map(|(a, b0)| std::format!("\"{}\"", TokenClient::new(e, &token).balance(a) - b0))
                .collect();
            let tr: std::vec::Vec<std::string::String> = b
                .locked
                .iter()
                .map(|x| {
                    std::format!(
                        "{{\"releaseAt\":\"{}\",\"amount\":\"{}\"}}",
                        x.release_at,
                        x.amount
                    )
                })
                .collect();
            let _ = write!(out, "      {{\"at\":\"{}\",\"token\":\"{}\",\"amount\":\"{}\",\"expect\":{{\"free\":\"{}\",\"locked\":[{}],\"toSave\":\"{}\",\"external\":[{}]}}}}{}\n",
                now, if ti == 0 { "A" } else { "B" }, amount, b.free, tr.join(","), save_delta, ext_delta.join(","), if k + 1 < steps { "," } else { "" });
        }
        let _ = write!(out, "    ]}}{}\n", if s + 1 < n { "," } else { "" });
    }
    out.push_str("  ]\n}\n");
    let path = std::format!("{}/golden/preview-vectors.json", env!("CARGO_MANIFEST_DIR"));
    if std::env::var("GOLDEN_WRITE").is_ok() {
        std::fs::create_dir_all(std::format!("{}/golden", env!("CARGO_MANIFEST_DIR"))).unwrap();
        std::fs::write(&path, &out).unwrap();
    }
    let committed = std::fs::read_to_string(&path)
        .expect("golden/preview-vectors.json missing: run with GOLDEN_WRITE=1");
    assert_eq!(
        committed, out,
        "engine output changed: regenerate golden vectors and check the TS preview"
    );
}
