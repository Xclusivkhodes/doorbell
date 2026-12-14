import { useMemo, useState } from 'react';
import { useOrgData } from '../state.tsx';
import { Empty, Loading, PageHead, Shell } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { buildItems } from '../lib/activity.ts';
import { useSubLabel } from './Overview.tsx';

export default function ActivityPage() {
  const { snap, act } = useOrgData();
  const subLabel = useSubLabel();
  const [filter, setFilter] = useState<'all' | 'money' | 'config'>('all');
  const items = useMemo(() => (snap && act ? buildItems(act, snap.config.cursor, subLabel) : undefined), [snap, act, subLabel]);
  const shown = items?.filter((it) => filter === 'all' || (filter === 'money' ? it.amount !== undefined : it.amount === undefined));
  return (
    <Shell active="/activity" crumbs={<b>Activity</b>}>
      <PageHead title="Activity" sub={act ? 'Vault, token and guardian events from ledger ' + act.fromLedger.toLocaleString() + ' to ' + act.latestLedger.toLocaleString() + ', newest first' : 'Reading events'}
        actions={<div className="seg">{(['all', 'money', 'config'] as const).map((f) => <span key={f} className={f === filter ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'money' ? 'Payments' : 'Changes'}</span>)}</div>} />
      <div className="card card-pad" style={{ maxWidth: 900 }}>
        {!shown ? <Loading what="Reading events" /> : shown.length === 0 ? <Empty title="No activity in view">Events older than the RPC retention window are not shown; Stellar Expert keeps the full history.</Empty> : <Timeline items={shown} />}
      </div>
    </Shell>
  );
}
