import AppKit
import ApplicationServices
import ScreenCaptureKit

/// 应用激活不依赖辅助功能授权。只有能唯一匹配目标时才抬高应用内的具体窗口。
@MainActor
func focusWindow(id: CGWindowID, pid: pid_t?) async throws {
  let targetPID: pid_t?
  if let pid {
    targetPID = pid
  } else {
    let catalog = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    targetPID = catalog.windows.first { $0.windowID == id }?.owningApplication?.processID
  }
  guard let targetPID, let app = NSRunningApplication(processIdentifier: targetPID),
    app.isActive || app.activate()
  else { throw CaptureFailure("无法将目标应用置前") }
  guard AXIsProcessTrusted(),
    let row = (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first,
    row[kCGWindowOwnerPID as String] as? pid_t == targetPID
  else { return }
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(
    AXUIElementCreateApplication(targetPID), kAXWindowsAttribute as CFString, &value
  ) == .success, let windows = value as? [AXUIElement]
  else { return }
  let title = row[kCGWindowName as String] as? String ?? ""
  let matches = windows.filter { window in
    var name: CFTypeRef?
    return AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &name) == .success
      && name as? String == title
  }
  if matches.count == 1, let window = matches.first {
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
  }
}
