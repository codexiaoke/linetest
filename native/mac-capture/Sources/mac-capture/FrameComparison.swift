import CoreVideo
import Darwin

/// WindowServer 可以因遮挡层次或合成变化重发相同画面。只比较可见像素，跳过每行对齐的填充字节。
enum FrameComparison {
  static func identical(_ first: CVPixelBuffer, _ second: CVPixelBuffer) -> Bool {
    let format = CVPixelBufferGetPixelFormatType(first)
    guard format == CVPixelBufferGetPixelFormatType(second),
      CVPixelBufferGetWidth(first) == CVPixelBufferGetWidth(second),
      CVPixelBufferGetHeight(first) == CVPixelBufferGetHeight(second)
    else { return false }
    if first === second { return true }
    guard CVPixelBufferLockBaseAddress(first, .readOnly) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(first, .readOnly) }
    guard CVPixelBufferLockBaseAddress(second, .readOnly) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(second, .readOnly) }
    if format == kCVPixelFormatType_32BGRA {
      return equalRows(
        CVPixelBufferGetBaseAddress(first), CVPixelBufferGetBytesPerRow(first),
        CVPixelBufferGetBaseAddress(second), CVPixelBufferGetBytesPerRow(second),
        widthBytes: CVPixelBufferGetWidth(first) * 4, height: CVPixelBufferGetHeight(first))
    }
    guard format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      CVPixelBufferGetPlaneCount(first) == 2, CVPixelBufferGetPlaneCount(second) == 2
    else { return false }
    for plane in 0..<2 {
      let bytes = CVPixelBufferGetWidthOfPlane(first, plane) * (plane == 0 ? 1 : 2)
      if !equalRows(
        CVPixelBufferGetBaseAddressOfPlane(first, plane),
        CVPixelBufferGetBytesPerRowOfPlane(first, plane),
        CVPixelBufferGetBaseAddressOfPlane(second, plane),
        CVPixelBufferGetBytesPerRowOfPlane(second, plane),
        widthBytes: bytes, height: CVPixelBufferGetHeightOfPlane(first, plane))
      {
        return false
      }
    }
    return true
  }

  private static func equalRows(
    _ a: UnsafeMutableRawPointer?, _ strideA: Int, _ b: UnsafeMutableRawPointer?, _ strideB: Int,
    widthBytes: Int, height: Int
  ) -> Bool {
    guard let a, let b, widthBytes > 0, widthBytes <= min(strideA, strideB) else { return false }
    if strideA == widthBytes && strideB == widthBytes {
      return memcmp(a, b, widthBytes * height) == 0
    }
    for row in 0..<height {
      if memcmp(a.advanced(by: row * strideA), b.advanced(by: row * strideB), widthBytes) != 0 {
        return false
      }
    }
    return true
  }
}
