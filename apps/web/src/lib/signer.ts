import { Keypair, type xdr, hash, TransactionBuilder } from '@stellar/stellar-sdk';
import { NET, server } from './net.ts';

/**
 * Who signs. Two kinds: a throwaway testnet key kept in this browser
 * (localStorage, Friendbot-funded) or a wallet through Stellar Wallets Kit.
 */
export interface Signer {
  kind: 'local' | 'wallet';
  address: string;
  label: string;
  /** Signs a transaction envelope (base64 XDR) and returns the signed XDR. */
  signTx(envelopeXdr: string): Promise<string>;
  /** Signs a Soroban auth entry preimage; returns the raw ed25519 signature. */
  signAuth(preimage: xdr.HashIdPreimage, payload: Uint8Array): Promise<Uint8Array>;
  /** Only for the local key: lets this tab run the keeper engine. */
  keypair?: Keypair;
}

const LOCAL_KEY = 'doorbell.localKey.testnet';
const WALLET_ID = 'doorbell.walletId';

export function localSigner(kp: Keypair): Signer {
  return {
    kind: 'local',
    address: kp.publicKey(),
    label: 'Local testnet key',
    keypair: kp,
    async signTx(envXdr) {
      const tx = TransactionBuilder.fromXDR(envXdr, NET.passphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
    async signAuth(_preimage, payload) {
      return kp.sign(Buffer.from(payload));
    },
  };
}

export function storedLocalKey(): Keypair | undefined {
  const s = localStorage.getItem(LOCAL_KEY);
  try {
    return s ? Keypair.fromSecret(s) : undefined;
  } catch {
    return undefined;
  }
}
export function saveLocalKey(kp: Keypair) {
  localStorage.setItem(LOCAL_KEY, kp.secret());
}
export function forgetLocalKey() {
  localStorage.removeItem(LOCAL_KEY);
}

export async function accountExists(g: string): Promise<boolean> {
  try {
    await server.getAccount(g);
    return true;
  } catch {
    return false;
  }
}

/** Funds a testnet account with Friendbot (retries; testnet Friendbot is flaky). */
export async function friendbot(g: string): Promise<void> {
  for (let i = 0; i < 4; i++) {
    if (await accountExists(g)) return;
    try {
      await fetch(NET.friendbotUrl + '/?addr=' + encodeURIComponent(g));
    } catch {
      /* retry */
    }
    for (let j = 0; j < 8; j++) {
      if (await accountExists(g)) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error('Friendbot could not fund ' + g);
}

// ---- Stellar Wallets Kit (loaded on demand: it is large)
type Kit = typeof import('@creit.tech/stellar-wallets-kit/sdk').StellarWalletsKit;
let kitPromise: Promise<Kit> | undefined;
export function loadKit(): Promise<Kit> {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { FreighterModule }, { xBullModule }, { AlbedoModule }, { LobstrModule }, { Networks }] = await Promise.all([
      import('@creit.tech/stellar-wallets-kit/sdk'),
      import('@creit.tech/stellar-wallets-kit/modules/freighter'),
      import('@creit.tech/stellar-wallets-kit/modules/xbull'),
      import('@creit.tech/stellar-wallets-kit/modules/albedo'),
      import('@creit.tech/stellar-wallets-kit/modules/lobstr'),
      import('@creit.tech/stellar-wallets-kit/types'),
    ]);
    StellarWalletsKit.init({
      modules: [new FreighterModule(), new xBullModule(), new AlbedoModule(), new LobstrModule()],
      network: Networks.TESTNET,
      authModal: { showInstallLabel: true },
    });
    return StellarWalletsKit;
  })();
  return kitPromise;
}

export function walletSigner(kit: Kit, address: string, walletId?: string): Signer {
  return {
    kind: 'wallet',
    address,
    label: walletId ? walletId.charAt(0).toUpperCase() + walletId.slice(1) : 'Wallet',
    async signTx(envXdr) {
      const { signedTxXdr } = await kit.signTransaction(envXdr, { networkPassphrase: NET.passphrase, address });
      return signedTxXdr;
    },
    async signAuth(preimage, payload) {
      const { signedAuthEntry } = await kit.signAuthEntry(preimage.toXDR('base64'), { networkPassphrase: NET.passphrase, address });
      const sig = Buffer.from(signedAuthEntry, 'base64');
      // Some wallets return the signature, others sign the hash: both are 64 bytes over hash(preimage).
      if (sig.length !== 64) throw new Error('wallet returned an unexpected auth signature (' + sig.length + ' bytes)');
      void hash; void payload;
      return sig;
    },
  };
}

export async function connectWallet(): Promise<Signer> {
  const kit = await loadKit();
  const { address } = await kit.authModal();
  let id: string | undefined;
  try {
    id = (kit.selectedModule as { productId?: string }).productId;
  } catch {
    /* none */
  }
  if (id) localStorage.setItem(WALLET_ID, id);
  return walletSigner(kit, address, id);
}
export const rememberedWallet = () => localStorage.getItem(WALLET_ID);
export const forgetWallet = () => localStorage.removeItem(WALLET_ID);
