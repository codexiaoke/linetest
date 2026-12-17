import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopApp } from './app';

const mount = document.getElementById('app');
if (mount) createRoot(mount).render(createElement(DesktopApp, { bridge: window.linetest }));
