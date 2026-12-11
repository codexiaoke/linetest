import { createContext } from 'react';
import type { DesktopBridgeApi } from '@linetest/contracts';

/** 抽屉通过当前宿主注入的只读接口加载素材详情。 */
export const AssetUnderstandingContext =
  createContext<DesktopBridgeApi['readAssetUnderstanding']>(undefined);

/** 文字精剪面板只向宿主请求本组选项的预览。 */
export const TalkingHeadPreviewContext =
  createContext<DesktopBridgeApi['previewTalkingHeadCut']>(undefined);
