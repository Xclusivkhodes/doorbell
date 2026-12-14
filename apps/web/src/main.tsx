import './polyfill.ts';
import './styles/tokens.css';
import './styles/components.css';
import './styles/app.css';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BASE } from './lib/live.ts';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, OrgDataProvider, useApp } from './state.tsx';
import { Loading } from './ui.tsx';
import Connect from './pages/Connect.tsx';
import Orgs from './pages/Orgs.tsx';
import Overview from './pages/Overview.tsx';
import Subs from './pages/Subs.tsx';
import SubDetail from './pages/SubDetail.tsx';
import RulesEditor from './pages/RulesEditor.tsx';
import Policy from './pages/Policy.tsx';
import Recovery from './pages/Recovery.tsx';
import ActivityPage from './pages/Activity.tsx';
import Pay from './pages/Pay.tsx';

/** Dashboard pages need a connected key and a chosen organisation. */
function Org({ children }: { children: ReactNode }) {
  const { signer, signerReady, org } = useApp();
  if (!signerReady) return <Loading what="Restoring your session" />;
  if (!signer) return <Navigate to="/connect" replace />;
  if (!org) return <Navigate to="/orgs" replace />;
  return <OrgDataProvider key={org.vaultId} org={org}>{children}</OrgDataProvider>;
}

function Home() {
  const { signer, signerReady, org } = useApp();
  if (!signerReady) return <Loading what="Restoring your session" />;
  return <Navigate to={!signer ? '/connect' : org ? '/overview' : '/orgs'} replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <BrowserRouter basename={BASE || undefined}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/connect" element={<Connect />} />
          <Route path="/orgs" element={<Orgs />} />
          <Route path="/pay/:w" element={<Pay />} />
          <Route path="/overview" element={<Org><Overview /></Org>} />
          <Route path="/subs" element={<Org><Subs /></Org>} />
          <Route path="/subs/:id" element={<Org><SubDetail /></Org>} />
          <Route path="/subs/:id/rules" element={<Org><RulesEditor /></Org>} />
          <Route path="/subs/:id/policy" element={<Org><Policy /></Org>} />
          <Route path="/recovery" element={<Org><Recovery /></Org>} />
          <Route path="/activity" element={<Org><ActivityPage /></Org>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AppProvider>
  </StrictMode>,
);
