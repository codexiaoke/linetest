import AppKit
import MacCaptureCore
import ScreenCaptureKit

struct CaptureFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

struct WindowRow: Encodable {
  let windowId: CGWindowID
  let pid: pid_t?
  let appName: String
  let title: String
  let width: Int
  let height: Int
}

enum WindowCatalog {
  static func windows(excluding pid: pid_t?) async throws -> [SCWindow] {
    let content: SCShareableContent
    do {
      content = try await SCShareableContent.excludingDesktopWindows(
        true, onScreenWindowsOnly: true)
    } catch {
      if (error as NSError).code == SCStreamError.Code.userDeclined.rawValue
        || !CGPreflightScreenCaptureAccess()
      {
        throw CaptureFailure("请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许 Linetest 或启动它的终端录制屏幕。")
      }
      throw error
    }
    guard CGPreflightScreenCaptureAccess() else {
      throw CaptureFailure("请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权后重试。")
    }
    return content.windows.filter { window in
      guard let app = window.owningApplication, app.processID != pid,
        app.processID != ProcessInfo.processInfo.processIdentifier,
        window.windowLayer >= CGWindowLevelForKey(.normalWindow),
        window.windowLayer < CGWindowLevelForKey(.mainMenuWindow),
        window.frame.width >= 1, window.frame.height >= 1
      else { return false }
      return !["com.apple.dock", "com.apple.systemuiserver", "com.apple.controlcenter"].contains(
        app.bundleIdentifier.lowercased())
        && app.applicationName.caseInsensitiveCompare("Linetest") != .orderedSame
        && (pid != nil || app.applicationName.caseInsensitiveCompare("Electron") != .orderedSame)
    }
  }
}

struct CaptureArguments {
  let command: String
  let pid: pid_t?
  let values: [String: String]

  init(_ arguments: [String]) throws {
    guard let command = arguments.first, ["list-windows", "focus-window", "record"].contains(command) else {
      throw CaptureFailure(
        "用法：mac-capture list-windows、focus-window --window-id ID [--pid PID] 或 record --window-id ID --output 文件 --events 文件 [--fps 30] [--exclude-pid PID]"
      )
    }
    let allowed: [String]
    switch command {
    case "record": allowed = ["--window-id", "--output", "--events", "--fps", "--exclude-pid"]
    case "focus-window": allowed = ["--window-id", "--pid"]
    default: allowed = ["--exclude-pid"]
    }
    var options: [String: String] = [:]
    var args = arguments.dropFirst().makeIterator()
    while let key = args.next() {
      guard allowed.contains(key), options[key] == nil, let value = args.next(), !value.isEmpty
      else {
        throw CaptureFailure("无效的命令行参数：\(key)")
      }
      options[key] = value
    }
    if let raw = options["--exclude-pid"] ?? options["--pid"] {
      guard let parsed = pid_t(raw), parsed > 0 else { throw CaptureFailure("进程 PID 无效") }
      pid = parsed
    } else {
      pid = nil
    }
    self.command = command
    values = options
  }
}

/// stdout 每条协议消息独占一行，诊断只写 stderr。
func emit<T: Encodable>(_ value: T) throws {
  var bytes = try JSONEncoder().encode(value)
  bytes.append(0x0a)
  try FileHandle.standardOutput.write(contentsOf: bytes)
}

@main
enum CaptureCLI {
  @MainActor static func main() {
    let application = NSApplication.shared
    application.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        try await run()
        exit(EXIT_SUCCESS)
      } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(EXIT_FAILURE)
      }
    }
    // AppKit 在主线程派发全局鼠标事件；无窗口工具不激活、不抢走目标应用焦点。
    application.run()
  }

  @MainActor private static func run() async throws {
    let args = try CaptureArguments(Array(CommandLine.arguments.dropFirst()))
    if args.command == "list-windows" {
      let windows = try await WindowCatalog.windows(excluding: args.pid)
      try emit(
        windows.map {
          WindowRow(
            windowId: $0.windowID, pid: $0.owningApplication?.processID,
            appName: $0.owningApplication?.applicationName ?? "",
            title: $0.title ?? "", width: Int($0.frame.width), height: Int($0.frame.height))
        })
      return
    }
    guard let id = UInt32(args.values["--window-id"] ?? ""), id > 0 else {
      throw CaptureFailure("目标窗口 ID 无效")
    }
    if args.command == "focus-window" {
      try await focusWindow(id: id, pid: args.pid)
      return
    }
    guard let output = args.values["--output"], let events = args.values["--events"],
      let fps = Int(args.values["--fps"] ?? "30"), (1...120).contains(fps)
    else {
      throw CaptureFailure("录制需要有效窗口 ID、MP4 与事件文件路径，帧率范围为 1 至 120。")
    }
    let movie = URL(fileURLWithPath: output).standardizedFileURL
    let sidecar = URL(fileURLWithPath: events).standardizedFileURL
    guard movie != sidecar,
      ![movie, sidecar].contains(where: { FileManager.default.fileExists(atPath: $0.path) })
    else {
      throw CaptureFailure("录制输出必须是两个尚不存在的文件")
    }
    let stop = CaptureStop()
    defer { stop.close() }
    guard
      let window = try await WindowCatalog.windows(excluding: args.pid).first(where: {
        $0.windowID == id
      })
    else {
      throw CaptureFailure("目标窗口已关闭或不允许采集")
    }
    try await recordWindow(window, movie: movie, events: sidecar, fps: fps, stop: stop)
    try emit(["event": "completed"])
  }
}
