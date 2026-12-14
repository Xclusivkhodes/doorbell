import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { connectWallet as kitConnect, forgetLocalKey, forgetWallet, loadKit, localSigner, rememberedWallet, storedLocalKey, walletSigner, type Signer } from './lib/signer.ts';
import { readActivity, readOrg, type Activity, type OrgSnapshot } from './lib/vault.ts';

export interface OrgRef { vaultId: string; name: string; deployLedger?: number }

const ORGS = 'doorbell.orgs';
const CURRENT = 'doorbell.currentOrg';
const SIGNER_KIND = 'doorbell.signerKind';

interface AppCtx {
  signer?: Signer;
  signerReady: boolean;
  useLocal(s: Signer): void;
  connectWallet(): Promise<void>;
  disconnect(): void;
  orgs: OrgRef[];
  org?: OrgRef;
  selectOrg(vaultId: string): void;
  addOrg(o: OrgRef): void;
  removeOrg(vaultId: string): void;
}
const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

const loadOrgs = (): OrgRef[] => {
  try {
    return JSON.parse(localStorage.getItem(ORGS) ?? '[]');
  } catch {
    return [];
  }
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [signer, setSigner] = useState<Signer>();
  const [signerReady, setReady] = useState(false);
  const [orgs, setOrgs] = useState<OrgRef[]>(loadOrgs);
  const [current, setCurrent] = useState<string | null>(() => localStorage.getItem(CURRENT));

  useEffect(() => {
    (async () => {
      const kind = localStorage.getItem(SIGNER_KIND);
      if (kind === 'local') {
        const kp = storedLocalKey();
        if (kp) setSigner(localSigner(kp));
      } else if (kind === 'wallet' && rememberedWallet()) {
        try {
          const kit = await loadKit();
          kit.setWallet(rememberedWallet()!);
          const { address } = await kit.getAddress();
          setSigner(walletSigner(kit, address, rememberedWallet()!));
        } catch {
          /* wallet not available: user reconnects */
        }
      }
      setReady(true);
    })();
  }, []);

  const persist = (next: OrgRef[]) => {
    setOrgs(next);
    localStorage.setItem(ORGS, JSON.stringify(next));
  };
  const value: AppCtx = {
    signer,
    signerReady,
    useLocal(s) {
      localStorage.setItem(SIGNER_KIND, 'local');
      setSigner(s);
    },
    async connectWallet() {
      const s = await kitConnect();
      localStorage.setItem(SIGNER_KIND, 'wallet');
      setSigner(s);
    },
    disconnect() {
      localStorage.removeItem(SIGNER_KIND);
      forgetWallet();
      setSigner(undefined);
    },
    orgs,
    org: orgs.find((o) => o.vaultId === current) ?? orgs[0],
    selectOrg(id) {
      localStorage.setItem(CURRENT, id);
      setCurrent(id);
    },
    addOrg(o) {
      persist([...orgs.filter((x) => x.vaultId !== o.vaultId), o]);
      localStorage.setItem(CURRENT, o.vaultId);
      setCurrent(o.vaultId);
    },
    removeOrg(id) {
      persist(orgs.filter((x) => x.vaultId !== id));
    },
  };
  void forgetLocalKey;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ---------------------------------------------------------------- org data (chain reads, shared by the pages)
interface OrgData {
  snap?: OrgSnapshot;
  act?: Activity;
  error?: string;
  loading: boolean;
  reload(): Promise<void>;
}
const DataCtx = createContext<OrgData>({ loading: true, reload: async () => {} });
export const useOrgData = () => useContext(DataCtx);

export function OrgDataProvider({ org, children }: { org: OrgRef; children: ReactNode }) {
  const [snap, setSnap] = useState<OrgSnapshot>();
  const [act, setAct] = useState<Activity>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const s = await readOrg(org.vaultId);
      if (my !== seq.current) return;
      setSnap(s);
      setError(undefined);
      const a = await readActivity(org.vaultId, s.config.admin, org.deployLedger);
      if (my !== seq.current) return;
      setAct(a);
    } catch (e) {
      if (my === seq.current) setError(String((e as Error).message ?? e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [org.vaultId, org.deployLedger]);
  useEffect(() => {
    setSnap(undefined);
    setAct(undefined);
    void reload();
    const t = setInterval(() => void reload(), 30_000);
    return () => clearInterval(t);
  }, [reload]);
  const v = useMemo(() => ({ snap, act, error, loading, reload }), [snap, act, error, loading, reload]);
  return <DataCtx.Provider value={v}>{children}</DataCtx.Provider>;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const run = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      setState({ data: await fn(), loading: false });
    } catch (e) {
      setState({ error: String((e as Error).message ?? e), loading: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void run();
  }, [run]);
  return { ...state, reload: run };
}
