import AVFoundation
import XCTest

@testable import mac_capture

final class WindowRecorderTests: XCTestCase {
  func testFocusArgumentsAllowOptionalTargetPID() throws {
    let lookup = try CaptureArguments(["focus-window", "--window-id", "12"])
    XCTAssertNil(lookup.pid)
    XCTAssertEqual(lookup.values["--window-id"], "12")
    let explicit = try CaptureArguments(["focus-window", "--window-id", "12", "--pid", "34"])
    XCTAssertEqual(explicit.pid, 34)
    XCTAssertThrowsError(try CaptureArguments(["focus-window", "--pid", "0"]))
    XCTAssertThrowsError(try CaptureArguments(["focus-window", "--output", "/tmp/unused"]))
  }

  func testCompositorRedrawComparesVisibleLumaAndChroma() throws {
    func syntheticFrame() throws -> CVPixelBuffer {
      var pixel: CVPixelBuffer?
      let status = CVPixelBufferCreate(
        nil, 64, 32, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &pixel)
      XCTAssertEqual(status, kCVReturnSuccess)
      let frame = try XCTUnwrap(pixel)
      CVPixelBufferLockBaseAddress(frame, [])
      defer { CVPixelBufferUnlockBaseAddress(frame, []) }
      for plane in 0..<2 {
        let bytes = try XCTUnwrap(CVPixelBufferGetBaseAddressOfPlane(frame, plane))
        memset(
          bytes, 128,
          CVPixelBufferGetBytesPerRowOfPlane(frame, plane)
            * CVPixelBufferGetHeightOfPlane(frame, plane))
      }
      return frame
    }
    let first = try syntheticFrame()
    let second = try syntheticFrame()
    XCTAssertTrue(FrameComparison.identical(first, second))
    CVPixelBufferLockBaseAddress(second, [])
    let chroma = try XCTUnwrap(CVPixelBufferGetBaseAddressOfPlane(second, 1))
    chroma.storeBytes(of: UInt8(10), as: UInt8.self)
    CVPixelBufferUnlockBaseAddress(second, [])
    XCTAssertFalse(FrameComparison.identical(first, second))
  }

  /// 用内存像素走同一 H.264 编码与收尾路径；静止期间即使没有任何新帧也应可解码到片尾。
  func testStaticTailAndTimestampedClicks() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appendingPathComponent("test.mp4")
    let recorder = try WindowRecorder(movie: url, width: 128, height: 64, fps: 30) {
      XCTFail($0.localizedDescription)
    }
    var buffer: CVPixelBuffer?
    let attrs = [kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: String]]
    let status = CVPixelBufferCreate(
      nil, 128, 64, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &buffer)
    XCTAssertEqual(status, kCVReturnSuccess)
    let image = try XCTUnwrap(buffer)
    recorder.queue.sync {
      recorder.append(image, at: CMTime(value: 100, timescale: 1), changed: true)
    }
    recorder.click(at: 101, point: CGPoint(x: 0.25, y: 0.75))
    // 系统将完全相同的像素标为重绘时，点击以后的等待仍应从同一刻度开始。
    recorder.queue.sync {
      recorder.append(image, at: CMTime(value: 102, timescale: 1), changed: true)
    }
    let doc = try await recorder.finish(at: CMTime(value: 105, timescale: 1))
    XCTAssertEqual(doc.durationTicks, 300_000)
    XCTAssertEqual(doc.clicks.first?.tick, 60_000)
    XCTAssertEqual(doc.idleSpans.first?.startTick, 62_000)
    XCTAssertEqual(doc.idleSpans.first?.endTick, doc.durationTicks)
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration)
    XCTAssertEqual(duration.seconds, 5, accuracy: 1.0 / 600)
    let tracks = try await asset.loadTracks(withMediaType: .video)
    let formats = try await XCTUnwrap(tracks.first).load(.formatDescriptions)
    XCTAssertEqual(
      CMFormatDescriptionGetMediaSubType(try XCTUnwrap(formats.first)), kCMVideoCodecType_H264)
    let (frame, _) = try await AVAssetImageGenerator(asset: asset).image(
      at: CMTime(value: 49, timescale: 10))
    XCTAssertEqual(frame.width, 128)
  }
}
