import React from 'react';
import ReactDOM from 'react-dom/client';
import { Buffer } from 'buffer';
import './src/index.css';
import App from './App';
import { ToastProvider } from './services/ToastContext';
import { installBrowserElectronFallback } from './services/electronFallback';

// simple-peer depends on Buffer and global
if (typeof window !== 'undefined') {
  (window as any).Buffer = (window as any).Buffer || Buffer;
  (window as any).global = window;
  installBrowserElectronFallback();
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </React.StrictMode>
);
