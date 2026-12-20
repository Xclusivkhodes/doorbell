import { useMemo, useState } from 'react';
import { useOrgData } from '../state.tsx';
import { Empty, Loading, Shell } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { buildItems } from '../lib/activity.ts';
import { useSubLabel } from './Overview.tsx';

export default function ActivityPage() {
  const { snap, act } = useOrgData();
  const subLabel = useSubLabel();
  const [filter, setFilter] = useState<'all' | 'money' | 'config'>('all');
  const items = useMemo(() => (snap && act ? buildItems(act, snap.config.cursor, subLabel) : undefined), [snap, act, subLabel]);
  const shown = items?.filter((it) => filter === 'all' || (filter === 'money' ? it.amount !== undefined : it.amount === undefined));
  return (
    <Shell active="/activity">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Activity</h1>
          <p className="page-sub">Every payment, routing step and change in this vault, newest first. Every item verified on Stellar Testnet.</p>
        </div>
        <div className="page-actions"><div className="seg">{(['all', 'money', 'config'] as const).map((f) => <span key={f} className={f === filter ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'money' ? 'Payments' : 'Changes'}</span>)}</div></div>
      </div>
      <section className="sheet sheet-body" style={{ maxWidth: 960 }}>
        {!shown ? <Loading what="Reading events" /> : shown.length === 0 ? <Empty title="No activity in view">Older history is kept on Stellar Expert.</Empty> : <Timeline items={shown} />}
      </section>
      <OnChainProofDrawer />
    </Shell>
  );
}
