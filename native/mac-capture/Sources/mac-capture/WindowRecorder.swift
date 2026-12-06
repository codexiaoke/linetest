import AVFoundation
import MacCaptureCore
import ScreenCaptureKit

/// 帧和点击在同一队列汇合。首个已编码帧的 PTS 同时作为视频会话和事件时间轴原点。
final class WindowRecorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let queue = DispatchQueue(label: "linetest.capture.frames")
  private let writer: AVAssetWriter
  private let input: AVAssetWriterInput
  private let pixels: AVAssetWriterInputPixelBufferAdaptor
  private let failed: (Error) -> Void
  private let fps: Int
  private var timeline: CaptureEventTimeline?
  private var lastFrame: (time: CMTime, pixels: CVPixelBuffer)?

  init(movie: URL, width: Int, height: Int, fps: Int, failed: @escaping (Error) -> Void) throws {
    self.fps = fps
    self.failed = failed
    writer = try AVAssetWriter(outputURL: movie, fileType: .mp4)
    input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [AVVideoExpectedSourceFrameRateKey: fps],
      ])
    input.expectsMediaDataInRealTime = true
    pixels = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input, sourcePixelBufferAttributes: nil)
    super.init()
    guard writer.canAdd(input) else { throw CaptureFailure("本机不能编码此窗口尺寸的 H.264 画面") }
    writer.add(input)
    guard writer.startWriting() else { throw writer.error ?? CaptureFailure("无法创建 MP4 文件") }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { failed(error) }

  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    guard type == .screen, sample.isValid,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let frame = attachments.first, let status = frame[.status] as? Int,
      status == SCFrameStatus.complete.rawValue || status == SCFrameStatus.started.rawValue,
      let buffer = sample.imageBuffer
    else { return }
    append(
      buffer, at: sample.presentationTimeStamp,
      changed: (frame[.dirtyRects] as? [NSValue])?.isEmpty != true)
  }

  func append(_ buffer: CVPixelBuffer, at time: CMTime, changed: Bool) {
    guard time.isNumeric else { return }
    if writer.status == .failed {
      failed(writer.error ?? CaptureFailure("视频编码失败"))
      return
    }
    // 合成器重发同一帧时保持静止区间，片尾会用最后一帧延长到实际停止时刻。
    if let lastFrame, !changed || FrameComparison.identical(lastFrame.pixels, buffer) { return }
    guard input.isReadyForMoreMediaData else { return }
    let first = timeline == nil
    if first { writer.startSession(atSourceTime: time) }
    guard pixels.append(buffer, withPresentationTime: time) else {
      failed(writer.error ?? CaptureFailure("无法写入录制帧"))
      return
    }
    lastFrame = (time, buffer)
    if first { timeline = CaptureEventTimeline(firstFrameSeconds: time.seconds, fps: fps) }
    timeline?.changedFrame(at: time.seconds)
    if first {
      do { try emit(["event": "ready"]) } catch { failed(error) }
    }
  }

  func click(at seconds: Double, point: CGPoint) {
    queue.async { self.timeline?.click(at: seconds, point: point) }
  }

  /// 停流后冲刷串行队列，补写最后一个静止画面，保证长时间无刷新时 MP4 尾部和事件时长一致。
  func finish(at stopTime: CMTime) async throws -> CaptureEventsDocument {
    let (timeline, last) = queue.sync { (self.timeline, lastFrame) }
    guard let timeline, let last else { throw CaptureFailure("录制结束前未收到有效画面") }
    let frameDuration = CMTime(value: 1, timescale: Int32(fps))
    let end = CMTimeMaximum(stopTime, last.time + frameDuration)
    let tail = end - frameDuration
    if CMTimeCompare(tail, last.time) > 0 {
      let deadline = ContinuousClock.now + .seconds(3)
      while !input.isReadyForMoreMediaData && writer.status == .writing
        && ContinuousClock.now < deadline
      {
        try await Task.sleep(for: .milliseconds(10))
      }
      guard input.isReadyForMoreMediaData, pixels.append(last.pixels, withPresentationTime: tail)
      else {
        throw writer.error ?? CaptureFailure("末帧编码超时或失败")
      }
    }
    writer.endSession(atSourceTime: end)
    input.markAsFinished()
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? CaptureFailure("MP4 封装失败") }
    return timeline.document(endingAt: end.seconds)
  }

  func cancel() {
    queue.sync { if writer.status == .writing { writer.cancelWriting() } }
  }
}

// 暂存名由宿主和 CLI 共同约定，宿主强制退出工具后也能清除中途写入的字节。
private func writeEvents(_ document: CaptureEventsDocument, to url: URL) throws {
  let bytes = try JSONEncoder().encode(document)
  let temporary = url.path + ".tmp"
  let fd = open(temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
  guard fd >= 0 else { throw CaptureFailure("无法创建事件暂存文件：" + String(cString: strerror(errno))) }
  let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  defer { unlink(temporary) }
  try file.write(contentsOf: bytes)
  try file.synchronize()
  try file.close()
  guard renamex_np(temporary, url.path, UInt32(RENAME_EXCL)) == 0 else {
    throw CaptureFailure("无法提交事件文件：" + String(cString: strerror(errno)))
  }
}

@MainActor
func recordWindow(_ window: SCWindow, movie: URL, events: URL, fps: Int, stop: CaptureStop)
  async throws
{
  let filter = SCContentFilter(desktopIndependentWindow: window)
  let config = SCStreamConfiguration()
  let rect = filter.contentRect
  let scale = min(CGFloat(filter.pointPixelScale), 4096 / max(1, rect.width, rect.height))
  config.width = max(2, Int(rect.width * scale) / 2 * 2)
  config.height = max(2, Int(rect.height * scale) / 2 * 2)
  config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(fps))
  config.showsCursor = false
  config.capturesAudio = false
  config.ignoreShadowsSingleWindow = true
  config.ignoreGlobalClipSingleWindow = true
  // 固定输出尺寸；即使录制中调整窗口大小，窗口矩形仍映射到整张视频，没有黑边坐标偏移。
  config.scalesToFit = true
  config.preservesAspectRatio = false
  config.queueDepth = 5
  config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
  let recorder = try WindowRecorder(
    movie: movie, width: config.width, height: config.height, fps: fps
  ) { stop.finish(.failure($0)) }
  let clicks = WindowClickMonitor(windowID: window.windowID, clicked: recorder.click)
  defer { clicks.close() }
  let stream = SCStream(filter: filter, configuration: config, delegate: recorder)
  do {
    try clicks.start()
    try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: recorder.queue)
    try await stream.startCapture()
    var iterator = stop.events.makeAsyncIterator()
    let reason = await iterator.next()
    let end = CMClockGetTime(CMClockGetHostTimeClock())
    clicks.close()
    do { try await stream.stopCapture() } catch {
      // 窗口自行关闭时流可能已经停止，优先保留系统报告的原始中断原因。
      try reason?.get()
      throw error
    }
    try reason?.get()
    let document = try await recorder.finish(at: end)
    try writeEvents(document, to: events)
  } catch {
    recorder.cancel()
    try? FileManager.default.removeItem(at: movie)
    throw error
  }
}
