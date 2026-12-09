import {StrictMode, Suspense, lazy} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

// One-time data move from the old Firebase database (loads Firebase only on this page).
const MigrateFromFirestore = lazy(() => import('./components/MigrateFromFirestore.tsx'));
const isMigratePage = window.location.pathname.replace(/\/+$/, '') === '/migrate';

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
