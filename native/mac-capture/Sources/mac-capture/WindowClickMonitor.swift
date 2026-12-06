import AppKit
import MacCaptureCore

/// 只订阅发给其他应用的鼠标左键事件；工具没有可接收点击的窗口。纯鼠标监听无需订阅键盘。
@MainActor
final class WindowClickMonitor {
  let windowID: CGWindowID
  let clicked: (Double, CGPoint) -> Void
  private var monitor: Any?

  init(windowID: CGWindowID, clicked: @escaping (Double, CGPoint) -> Void) {
    self.windowID = windowID
    self.clicked = clicked
  }

  func start() throws {
    monitor = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
      guard let cgEvent = event.cgEvent else { return }
      self?.record(point: cgEvent.location, at: event.timestamp)
    }
    guard monitor != nil else { throw CaptureFailure("无法启动窗口鼠标点击监听") }
  }

  private func record(point: CGPoint, at seconds: Double) {
    guard
      let stack = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { return }
    for window in stack {
      guard let bounds = window[kCGWindowBounds as String] as? NSDictionary,
        let rect = CGRect(dictionaryRepresentation: bounds),
        let id = window[kCGWindowNumber as String] as? CGWindowID,
        (window[kCGWindowAlpha as String] as? Double ?? 1) > 0,
        rect.contains(point)
      else { continue }
      if let normalized = CoordinateMapper.normalized(point, in: rect, occluded: id != windowID) {
        clicked(seconds, normalized)
      }
      return
    }
  }

  func close() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }
}
