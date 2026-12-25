# Linetest 成片评测与回归基准

本目录记录 Linetest 成片质量的双轨评测协议：一条**自动化客观核验轨道**（`scripts/eval/evaluate-export.mjs`）用于拦截色彩、响度、相位、爆闪、停滞等可量化缺陷；一条**人工/导演盲测工艺轨道**用于对比改版前后在镜头语言、信息密度与观感上的真实提升。

## 基准题集

[evals/briefs.json](../../evals/briefs.json) 定义了 7 类典型成片任务（口播、抽象原理、软件 UI 复刻、卡点混剪、数据解读、9:16 竖屏产品片、定稿锁多轮返修）及其客观阈值。

真实导演验收必须遵循仓库铁律：在隔离配置的真实桌面端经真实 ACP 通道用自然语言驱动导演完整导出 MP4，再运行客观评测脚本并做人工视听抽检，禁止用脚本直拼工程替代导演能力评估。

## 自动化客观核验 CLI

```bash
# 直接审计任意导出的 MP4（默认自动查找随包 LGPL ffmpeg / ffprobe）
node scripts/eval/evaluate-export.mjs /path/to/export.mp4

# 绑定基准题集条目做门槛校验，并以 JSON 输出便于 CI/回归记录对比
node scripts/eval/evaluate-export.mjs /path/to/export.mp4 --brief beat-synced-vlog --json
```

可通过环境变量覆盖随包二进制路径：

- `LINETEST_FFMPEG_PATH`：指定 `ffmpeg` 可执行文件；
- `LINETEST_FFPROBE_PATH`：指定 `ffprobe` 可执行文件（默认取同目录 `ffprobe`）。

### 核验维度

| 维度 | 指标 | 判定说明 |
| --- | --- | --- |
| 色彩空间与范围 | `colorTagsOk`、`vuiColorOk` | 校验容器与 H.264 VUI 双层 Rec.709（`bt709/bt709/bt709/tv`），防浏览器与播放器发灰偏色 |
| 音画同步 | `avDriftSec` | 校验视频轨与音频轨总时长偏差（超过 `0.15s` 告警） |
| 响度与真峰值 | `lufs`、`truePeakDb` | 基于 FFmpeg `ebur128` 校验综合响度与 True Peak（`<= -1 dBTP`） |
| 单声道折合相位 | `monoFoldDropDb` | 对比立体声与单声道折合 RMS 能量差，`>= 6 dB` 判定存在相位抵消风险 |
| 结尾截断 | `tailPeakDb`、`tailAbrupt` | 检查末尾 120 ms 峰值是否硬切断（超过 `-18 dBFS` 且未明显回落时告警） |
| 黑屏与 4×4 局部爆闪 | `blackSegments`、`localFlashes` | `blackdetect` 拦截意外黑场；4×4 分块逐帧亮度差分拦截 1 帧单点闪动 |
| 节奏停滞窗口 | `pacing.lulls`、`weakestWindow` | 200 ms 窗口扫描全画面与中心 60% 区域运动量，定位最长静态停滞段与最弱/最强窗口 |

## 双盲工艺对比建议

迭代导演技能、转场或动效原语时，按以下步骤做 A/B 对比：

1. 对同一条 `brief` 在基线版本与候选版本分别经真实导演导出 `baseline.mp4` 与 `candidate.mp4`。
2. 先对两支片子分别运行 `node scripts/eval/evaluate-export.mjs <file> --brief <id> --json`，确认客观门槛无退化。
3. 将文件重命名为匿名编号（如 `A.mp4`、`B.mp4`），由评审者在静音与有声（含工作台「手机外放监听」模式）下分别评估：
   - 首屏 1 秒内主体是否立住、文字是否清晰不遮挡；
   - 视觉规则是否贯穿全片，转场是否贴合内容语义；
   - 运动起止是否干脆无机械匀速，音频与画面变化是否同步。
4. 记录胜出原因与共性短板，反哺技能文档与客观检测阈值。
