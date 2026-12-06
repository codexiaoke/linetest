import CoreGraphics

/// Quartz 以主屏左上角为原点；副屏原点可为负数，窗口坐标必须取自点击当时。
public enum CoordinateMapper {
  /// AppKit 与 Quartz 共享横轴，只围绕主屏上边缘翻转全局纵轴。
  public static func quartzPoint(fromAppKit point: CGPoint, primaryHeight: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: primaryHeight - point.y)
  }

  /// 只接受可见内容中的点。半开边界让相邻屏幕/窗口上的点击仅归属一侧。
  public static func normalized(_ point: CGPoint, in content: CGRect, occluded: Bool) -> CGPoint? {
    guard !occluded, content.width > 0, content.height > 0,
      point.x >= content.minX, point.x < content.maxX,
      point.y >= content.minY, point.y < content.maxY
    else { return nil }
    return CGPoint(
      x: min(1, max(0, (point.x - content.minX) / content.width)),
      y: min(1, max(0, (point.y - content.minY) / content.height)))
  }
}
