// Build-time settings for the hosted dashboard (GitHub Pages). All optional:
// a local `npm run web` has none of them and behaves exactly as before.
//   DOORBELL_BASE              public base path, e.g. /doorbell/
//   VITE_LIVE_VAULT_ID         the setup vault to offer as "Open the live vault"
//   VITE_LIVE_VAULT_LEDGER     its deploy ledger (scan floor for events)
//   VITE_KEEPER_WORKFLOW_URL   link to the scheduled keeper workflow
const env = import.meta.env as Record<string, string | undefined>;

/** The app's base path without a trailing slash ('' locally, '/doorbell' on Pages). */
export const BASE = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
/** Absolute URL of a public asset or route under the base path. */
export const asset = (p: string): string => BASE + '/' + p.replace(/^\//, '');
/** Shareable absolute /pay link for a W-address. */
export const payUrl = (w: string): string => location.origin + asset('pay/' + w);

export const LIVE_VAULT = env.VITE_LIVE_VAULT_ID
  ? { vaultId: env.VITE_LIVE_VAULT_ID, deployLedger: env.VITE_LIVE_VAULT_LEDGER ? Number(env.VITE_LIVE_VAULT_LEDGER) : undefined, name: 'Doorbell live vault (setup)' }
  : undefined;
export const KEEPER_WORKFLOW_URL = env.VITE_KEEPER_WORKFLOW_URL;
