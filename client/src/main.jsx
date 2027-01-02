import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import './index.css';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary';
import CanonicalUpdater from './components/CanonicalUpdater';
import { initPWA, updateAppServiceWorker } from './pwa';

// Register build-scoped Service Worker immediately on app launch
initPWA();

// Vite native dynamic-import failure recovery: if an open tab tries to load a deleted chunk
// after a new deployment, seamlessly swap to the latest build instead of crashing.
window.addEventListener('vite:preloadError', (event) => {
  if (!navigator.onLine) return;

  const PRELOAD_RELOAD_KEY = 'vite_preload_reload_at';
  const now = Date.now();
  try {
    const last = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY)) || 0;
    if (now - last < 15000) return;
    sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
  } catch {
    // Ignore storage errors
  }

  event.preventDefault();
  void updateAppServiceWorker(true);
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <CanonicalUpdater />
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>
);
