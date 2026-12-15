import type { SfxPresetId } from '../templates/director-packs.js';

/** 内置程序化微音效目录，统一 16-bit 48kHz PCM WAV 合成与音轨混音导出。 */
export const SFX_PRESET_CATALOG = [
  {
    id: 'pop',
    label: '弹出气泡',
    description: '轻快弹性上滑音，适合卡片、贴纸与角色弹入',
    durationTicks: 10_800,
  },
  {
    id: 'whoosh',
    label: '切场风声',
    description: '柔和滤波扫频，适合推拉转场与大卡片滑入',
    durationTicks: 21_600,
  },
  {
    id: 'ding',
    label: '灵光叮声',
    description: '清脆泛音钟声，适合灵感灯泡、重点揭晓与结论点亮',
    durationTicks: 33_000,
  },
  {
    id: 'check',
    label: '任务打勾',
    description: '清亮上行双音，适合待办勾选、通过验收与状态确认',
    durationTicks: 16_800,
  },
  {
    id: 'type',
    label: '轻快敲键',
    description: '短促木质击键声，适合打字机文字与代码步进',
    durationTicks: 7_200,
  },
  {
    id: 'click',
    label: '鼠标点击',
    description: '鼠标按下和弹起的短促双响',
    durationTicks: 4_800,
  },
  {
    id: 'swoosh',
    label: '荧光笔扫过',
    description: '高频柔和擦划声，适合荧光笔高亮、花括号与下划线绘制',
    durationTicks: 18_000,
  },
  {
    id: 'stamp',
    label: '印章落印',
    description: '低频扎实闷击，适合印章盖下与关键结论定锤',
    durationTicks: 13_200,
  },
  {
    id: 'chime',
    label: '收尾和弦',
    description: '温暖大三和弦铃音，适合章节收束与片尾总结',
    durationTicks: 48_000,
  },
  {
    id: 'marker',
    label: '荧光笔划过',
    description: '笔尖擦过纸面，适合圈画文档重点',
    durationTicks: 19_200,
  },
  {
    id: 'paper_flip',
    label: '纸卡翻动',
    description: '纸页翻起后轻落桌面，适合档案与白板卡片切换',
    durationTicks: 16_800,
  },
  {
    id: 'impact',
    label: '低音冲击',
    description: '低音迅速下潜，适合开场、数字落下与重大转折',
    durationTicks: 33_000,
  },
  {
    id: 'riser',
    label: '悬念上扬',
    description: '气流与和声渐强，适合揭晓前蓄势',
    durationTicks: 57_000,
  },
  {
    id: 'alert',
    label: '风控警报',
    description: '两声短促提示，适合异常标红与风险提醒',
    durationTicks: 25_200,
  },
  {
    id: 'glitch',
    label: '数字故障',
    description: '断续电子噪点，适合信号中断与异常切换',
    durationTicks: 14_400,
  },
  {
    id: 'bubble',
    label: '消息气泡',
    description: '水滴双音弹起，适合聊天消息出现',
    durationTicks: 12_000,
  },
  {
    id: 'shutter',
    label: '快门定格',
    description: '机械快门开合，适合截图与证据定格',
    durationTicks: 10_800,
  },
] as const satisfies readonly {
  readonly id: SfxPresetId;
  readonly label: string;
  readonly description: string;
  readonly durationTicks: number;
}[];
