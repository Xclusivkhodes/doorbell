//! Golden vectors for the dashboard's client-side validation mirrors.
//! Random rule lists and spending policies run through the contract's own
//! `rules::validate` (via `set_rules`), `validate_policy` and
//! `policy_tightens`. The output is committed at golden/validation-vectors.json;
//! apps/web/test/validate.test.ts replays it through the TS mirrors, which must
//! return the same error code (or the same tighten verdict) for every vector.
//! Regenerate with: GOLDEN_WRITE=1 cargo test -p doorbell-vault golden
extern crate std;

use std::fmt::Write as _;
use std::string::String as S;
use std::vec::Vec as V;

use soroban_sdk::{testutils::Address as _, Address, Env, String, Vec};

use crate::rules::{policy_tightens, validate_policy, MAX_LOCK_SECS};
use crate::{
    Beneficiaries, Controller, Dest, Rule, Share, SpendPolicy, Split, SweepOver, TimeLock, Vault,
    VaultClient,
};

struct Rng(u64);
impl Rng {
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
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[(self.next() % xs.len() as u64) as usize]
    }
}

fn bps(r: &mut Rng) -> u32 {
    if r.chance(30) {
        r.pick(&[0u32, 1, 2_500, 5_000, 9_999, 10_000, 10_001])
    } else {
        r.range(1, 6_000) as u32
    }
}

struct Ctx {
    env: Env,
    vault: Address,
    tokens: [Address; 3], // A, B allow-listed; U not
    ext: V<Address>,      // X0..X3
}

impl Ctx {
    fn tok(&self, r: &mut Rng) -> (Option<Address>, &'static str) {
        match r.range(0, 9) {
            0..=3 => (None, "null"),
            4..=5 => (Some(self.tokens[0].clone()), "\"A\""),
            6..=7 => (Some(self.tokens[1].clone()), "\"B\""),
            _ => (Some(self.tokens[2].clone()), "\"U\""),
        }
    }
    fn ext(&self, r: &mut Rng) -> (Address, S) {
        if r.chance(6) {
            (self.vault.clone(), "\"VAULT\"".into())
        } else {
            let i = r.range(0, 3) as usize;
            (self.ext[i].clone(), std::format!("\"X{}\"", i))
        }
    }
}

#[test]
#[allow(clippy::write_with_newline)]
fn golden_validation_vectors() {
    let env = Env::default();
    env.mock_all_auths();
    let now: u64 = 1_000_000;
    soroban_sdk::testutils::Ledger::set_timestamp(&env.ledger(), now);
    let admin = Address::generate(&env);
    let vault = env.register(Vault, (admin, Address::generate(&env)));
    let c = VaultClient::new(&env, &vault);
    let issuer = Address::generate(&env);
    let tokens = [0, 1, 2].map(|_| {
        env.register_stellar_asset_contract_v2(issuer.clone())
            .address()
    });
    c.allow_token(&tokens[0], &0);
    c.allow_token(&tokens[1], &0);
    let no_limits = SpendPolicy {
        per_tx_max: 0,
        period_max: 0,
        period_secs: 0,
        allowed_dests: Vec::new(&env),
    };
    for _ in 0..3 {
        c.register_sub(
            &Address::generate(&env),
            &String::from_str(&env, "s"),
            &Controller::Admin,
            &Vec::new(&env),
            &no_limits,
        );
    }
    let ctx = Ctx {
        ext: (0..4).map(|_| Address::generate(&env)).collect(),
        env: env.clone(),
        vault: vault.clone(),
        tokens,
    };
    let e = &ctx.env;
    let mut r = Rng(0xD00B_E11C_0FFE_E123);
    let mut out = S::from("{\n  \"source\": \"contracts/vault/src/test_golden_validation.rs (real rules::validate / validate_policy / policy_tightens)\",\n");
    let _ = write!(out, "  \"now\": \"{}\",\n  \"selfId\": \"2\",\n  \"subIds\": [\"1\", \"2\", \"3\"],\n  \"maxLockSecs\": \"{}\",\n  \"rules\": [\n", now, MAX_LOCK_SECS);
    let n_rules = 400;
    let mut codes = std::collections::BTreeMap::new();
    // The last vectors are hand-built route-count edges (16 routes ok, 17 not):
    // random lists almost never get that far without an earlier error.
    let crafted: [&[u64]; 4] = [&[8, 8], &[8, 8, 1], &[6, 6, 6], &[8, 7]];
    for k in 0..n_rules {
        let count = if r.chance(5) { 9 } else { r.range(0, 5) };
        let mut rules = Vec::new(e);
        let mut rj: V<S> = V::new();
        let ci = (k + crafted.len()).checked_sub(n_rules);
        if let Some(ci) = ci {
            for &ns in crafted[ci] {
                let mut shares = Vec::new(e);
                let mut sj: V<S> = V::new();
                for i in 0..ns {
                    shares.push_back(Share {
                        to: ctx.ext[(i % 4) as usize].clone(),
                        bps: 100,
                    });
                    sj.push(std::format!("{{\"to\":\"X{}\",\"bps\":100}}", i % 4));
                }
                rules.push_back(Rule::Beneficiaries(Beneficiaries {
                    token: None,
                    shares,
                }));
                rj.push(std::format!(
                    "{{\"kind\":\"beneficiaries\",\"token\":null,\"shares\":[{}]}}",
                    sj.join(",")
                ));
            }
        }
        for _ in 0..(if ci.is_some() { 0 } else { count }) {
            let (tk, tj) = ctx.tok(&mut r);
            match r.range(0, 3) {
                0 => {
                    let b = bps(&mut r);
                    let (dest, dj) = if r.chance(55) {
                        let id = r.pick(&[1u64, 3, 3, 1, 2, 0, 9]);
                        (Dest::Sub(id), std::format!("{{\"sub\":\"{}\"}}", id))
                    } else {
                        let (a, aj) = ctx.ext(&mut r);
                        (Dest::External(a), std::format!("{{\"external\":{}}}", aj))
                    };
                    rules.push_back(Rule::Split(Split {
                        token: tk,
                        bps: b,
                        dest,
                    }));
                    rj.push(std::format!(
                        "{{\"kind\":\"split\",\"token\":{},\"bps\":{},\"dest\":{}}}",
                        tj,
                        b,
                        dj
                    ));
                }
                1 => {
                    let ns = if r.chance(14) {
                        r.pick(&[0u64, 9, 8, 8, 8])
                    } else {
                        r.range(1, 4)
                    };
                    let mut shares = Vec::new(e);
                    let mut sj: V<S> = V::new();
                    for _ in 0..ns {
                        let b = bps(&mut r);
                        let (a, aj) = ctx.ext(&mut r);
                        shares.push_back(Share { to: a, bps: b });
                        sj.push(std::format!("{{\"to\":{},\"bps\":{}}}", aj, b));
                    }
                    rules.push_back(Rule::Beneficiaries(Beneficiaries { token: tk, shares }));
                    rj.push(std::format!(
                        "{{\"kind\":\"beneficiaries\",\"token\":{},\"shares\":[{}]}}",
                        tj,
                        sj.join(",")
                    ));
                }
                2 => {
                    let b = bps(&mut r);
                    let at = match r.range(0, 5) {
                        0 => now - 10,
                        1 => now,
                        2 => now + MAX_LOCK_SECS,
                        3 => now + MAX_LOCK_SECS + 1,
                        _ => now + r.range(1, 400 * 86_400),
                    };
                    rules.push_back(Rule::TimeLock(TimeLock {
                        token: tk,
                        bps: b,
                        release_at: at,
                    }));
                    rj.push(std::format!(
                        "{{\"kind\":\"timeLock\",\"token\":{},\"bps\":{},\"releaseAt\":\"{}\"}}",
                        tj,
                        b,
                        at
                    ));
                }
                _ => {
                    let th: i128 = if r.chance(12) {
                        -1
                    } else {
                        r.range(0, 1_000_000_000) as i128
                    };
                    let (a, aj) = ctx.ext(&mut r);
                    rules.push_back(Rule::SweepOver(SweepOver {
                        token: tk,
                        threshold: th,
                        dest: a,
                    }));
                    rj.push(std::format!(
                        "{{\"kind\":\"sweepOver\",\"token\":{},\"threshold\":\"{}\",\"dest\":{}}}",
                        tj,
                        th,
                        aj
                    ));
                }
            }
        }
        let code: u32 = match c.try_set_rules(&2, &rules) {
            Ok(_) => 0,
            Err(Ok(err)) => err as u32,
            Err(Err(_)) => panic!("host error for vector {}", k),
        };
        *codes.entry(code).or_insert(0u32) += 1;
        let _ = write!(
            out,
            "    {{\"code\":{},\"rules\":[{}]}}{}\n",
            code,
            rj.join(","),
            if k + 1 < n_rules { "," } else { "" }
        );
    }
    out.push_str("  ],\n  \"policies\": [\n");
    let dest_pool: V<Address> = (0..4).map(|_| Address::generate(e)).collect();
    let pol = |r: &mut Rng| -> (SpendPolicy, S) {
        let lim = |r: &mut Rng| -> i128 {
            if r.chance(10) {
                -1
            } else {
                r.pick(&[0i128, 0, 1, 50, 100, 100, 500])
            }
        };
        let per_tx = lim(r);
        let period_max = lim(r);
        let period_secs = r.pick(&[0u64, 3_600, 86_400, 86_400, 604_800]);
        let nd = if r.chance(4) { 9 } else { r.range(0, 3) };
        let mut d = Vec::new(e);
        let mut dj: V<S> = V::new();
        for _ in 0..nd {
            let i = r.range(0, 3) as usize;
            if nd == 9 || !d.contains(&dest_pool[i]) {
                d.push_back(dest_pool[i].clone());
                dj.push(std::format!("\"D{}\"", i));
            }
        }
        (
            SpendPolicy { per_tx_max: per_tx, period_max, period_secs, allowed_dests: d },
            std::format!("{{\"perTxMax\":\"{}\",\"periodMax\":\"{}\",\"periodSecs\":\"{}\",\"allowedDests\":[{}]}}", per_tx, period_max, period_secs, dj.join(",")),
        )
    };
    let n_pol = 300;
    let mut tight = 0;
    for k in 0..n_pol {
        let (old, oj) = pol(&mut r);
        let (new, nj) = if r.chance(40) {
            // A deliberate tightening/loosening of old, so both verdicts are well covered.
            let mut n = old.clone();
            let mut j = oj.clone();
            if r.chance(50) && old.per_tx_max > 1 {
                n.per_tx_max = old.per_tx_max - 1;
                j = j.replacen(
                    &std::format!("\"perTxMax\":\"{}\"", old.per_tx_max),
                    &std::format!("\"perTxMax\":\"{}\"", n.per_tx_max),
                    1,
                );
            } else if old.period_max > 0 {
                n.period_secs = old.period_secs.saturating_sub(1);
                j = j.replacen(
                    &std::format!("\"periodSecs\":\"{}\"", old.period_secs),
                    &std::format!("\"periodSecs\":\"{}\"", n.period_secs),
                    1,
                );
            }
            (n, j)
        } else {
            pol(&mut r)
        };
        let code = match validate_policy(&new) {
            Ok(()) => 0,
            Err(err) => err as u32,
        };
        let t = policy_tightens(&new, &old);
        tight += t as u32;
        let _ = write!(
            out,
            "    {{\"old\":{},\"new\":{},\"code\":{},\"tightens\":{}}}{}\n",
            oj,
            nj,
            code,
            t,
            if k + 1 < n_pol { "," } else { "" }
        );
    }
    out.push_str("  ]\n}\n");
    // Coverage: every validation error the rules path can return shows up.
    for want in [0u32, 3, 8, 9, 10, 11, 12, 13, 14, 25] {
        assert!(
            codes.contains_key(&want),
            "no vector produced code {} ({:?})",
            want,
            codes
        );
    }
    assert!(
        tight > 40 && tight < n_pol - 40,
        "tighten verdicts unbalanced: {}",
        tight
    );
    let path = std::format!(
        "{}/golden/validation-vectors.json",
        env!("CARGO_MANIFEST_DIR")
    );
    if std::env::var("GOLDEN_WRITE").is_ok() {
        std::fs::write(&path, &out).unwrap();
    }
    let committed = std::fs::read_to_string(&path)
        .expect("golden/validation-vectors.json missing: run with GOLDEN_WRITE=1");
    assert_eq!(
        committed, out,
        "validation changed: regenerate golden vectors and update the web mirrors"
    );
}
