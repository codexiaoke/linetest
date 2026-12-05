import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopBridgeApi } from '@linetest/contracts';
import { DesktopApp } from './Workbench';
import './theme-tokens.css';

declare global {
  interface Window {
    /** 沙箱预加载层提供的固定作品接口。 */ linetest: DesktopBridgeApi;
  }
}
const mount = document.getElementById('app');
if (mount) createRoot(mount).render(createElement(DesktopApp, { bridge: window.linetest }));
