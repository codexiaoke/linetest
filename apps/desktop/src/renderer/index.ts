import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopApp } from './app/DesktopApp';
import './shared/styles/theme-tokens.css';

const mount = document.getElementById('app');
if (mount) createRoot(mount).render(createElement(DesktopApp, { bridge: window.linetest }));
