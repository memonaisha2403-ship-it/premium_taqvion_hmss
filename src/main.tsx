import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { initCloudSync } from './api/cloudSync';
import App from './App.tsx';
import './index.css';

registerSW({ immediate: true });
initCloudSync();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
