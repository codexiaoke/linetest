# macOS 单窗口采集

在 macOS 14 或更高版本、安装 Xcode 的机器上，进入本目录运行 `swift test` 和 `swift build -c release`。桌面主进程从本目录的 `.build/release/mac-capture` 加载工具，也可用 `LINETEST_MAC_CAPTURE_BIN` 指定本机编译的可执行文件。

```sh
.build/release/mac-capture list-windows --exclude-pid "$$"
.build/release/mac-capture focus-window --window-id 123 --pid 456
.build/release/mac-capture record --window-id 123 --output /tmp/demo.mp4 --events /tmp/demo.events.json --fps 30
```

`list-windows` 输出窗口数组和所属进程 PID。`focus-window` 激活目标应用，省略 PID 时按窗口 ID 查找。已授权辅助功能且能匹配窗口时，会再将该窗口置前。录制要求两个尚未存在的输出文件。工具通过 ScreenCaptureKit 捕获单个窗口，去除原生指针和阴影。首帧写入后 stdout 输出一行 `{"event":"ready"}`。输入一行 `stop`、关闭控制管道或发送 `SIGINT` / `SIGTERM` 均可停止。MP4 完成封装且事件文件原子落盘后才输出 `{"event":"completed"}` 并以 0 退出。错误原因写入 stderr。

旁车采用 v1 格式，首个已写入的视频帧为零点，每秒 60,000 刻度。左键点击只保留属于目标窗口的归一化坐标。两次画面变化或点击之间，连续至少 2.5 秒的静止时间可供裁剪。录制中的窗口尺寸变化按固定输出尺寸缩放。

工作台将原件和事件保存在当前作品的 `assets/captures/`。停止录制后，素材登记、主轨片段与选用的光标或推近特效共用一步撤销。裁剪等待使用原片时间范围拆分片段，保留原始文件和各段特效，整次操作可以撤销。定稿片段需由创作者先解锁。
