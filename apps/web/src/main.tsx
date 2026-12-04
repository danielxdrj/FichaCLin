import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { SessionProvider } from './lib/session';
import { AppearanceProvider } from './lib/appearance';
import { ToastProvider } from './components/ui';
import '@fontsource-variable/geist';
import './styles/app.css';

// A aparência guardada já foi aplicada por public/aparencia.js, antes de a página aparecer.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <AppearanceProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </AppearanceProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
