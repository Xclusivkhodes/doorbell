import { Asset, Networks } from '@stellar/stellar-sdk';

/** Stellar testnet (Protocol 30). Override the RPC URL with your own node if needed. */
export const TESTNET = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  friendbotUrl: 'https://friendbot.stellar.org',
  passphrase: Networks.TESTNET,
  explorer: 'https://stellar.expert/explorer/testnet',
} as const;

/** Circle's testnet USDC (classic asset + its Stellar Asset Contract). */
export const TESTNET_USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');

export const xlmSac = (passphrase: string = TESTNET.passphrase): string =>
  Asset.native().contractId(passphrase);
export const usdcSac = (passphrase: string = TESTNET.passphrase): string =>
  TESTNET_USDC.contractId(passphrase);

export const txUrl = (hash: string): string => `${TESTNET.explorer}/tx/${hash}`;
export const contractUrl = (id: string): string => `${TESTNET.explorer}/contract/${id}`;
