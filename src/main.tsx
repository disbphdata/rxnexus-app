import {StrictMode, Suspense, lazy} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

// The one-time data move from Firebase (/migrate) is finished and switched off: running it
// again would overwrite newer data in Supabase with old Firestore copies. To use it again,
// set MIGRATE_PAGE_ENABLED to true and deploy.
const MIGRATE_PAGE_ENABLED = false;
const MigrateFromFirestore = lazy(() => import('./components/MigrateFromFirestore.tsx'));
const isMigratePage = MIGRATE_PAGE_ENABLED && window.location.pathname.replace(/\/+$/, '') === '/migrate';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {isMigratePage ? (
        <Suspense fallback={null}>
          <MigrateFromFirestore />
        </Suspense>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
);
