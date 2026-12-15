import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { lockCustomSceneFunctionConstructors } from '@linetest/scene-runtime';
import { DesktopApp } from './app';

// 在挂载界面前永久封闭函数原型 .constructor，阻断自定义画面借动态属性拼接逃逸访问 window.linetest。
lockCustomSceneFunctionConstructors();

const mount = document.getElementById('app');
if (mount) createRoot(mount).render(createElement(DesktopApp, { bridge: window.linetest }));
