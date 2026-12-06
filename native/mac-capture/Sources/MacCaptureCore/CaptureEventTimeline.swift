import Foundation

/// 事件一律使用首个成功写入的视频帧为原点，以每秒六万刻度记录。
public struct CaptureClick: Codable, Equatable {
  public let tick: Int
  public let x: Double
  public let y: Double
}

/// 可裁剪的原片半开区间。
public struct IdleSpan: Codable, Equatable {
  public let startTick: Int
  public let endTick: Int
}

/// 原生写出的完整 v1 旁车与工作台 IPC 使用相同的字段名和单位。
public struct CaptureEventsDocument: Codable, Equatable {
  public let schemaVersion: Int
  public let fps: Double?
  public let durationTicks: Int?
  public let clicks: [CaptureClick]
  public let idleSpans: [IdleSpan]
}

extension CaptureEventsDocument {
  /// 缺省帧率或时长的旧旁车仍可读取；拒绝未知版本以及无法跨进程准确表示的刻度。
  public init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    schemaVersion =
      fields.contains(.schemaVersion) ? try fields.decode(Int.self, forKey: .schemaVersion) : 1
    fps = fields.contains(.fps) ? try fields.decode(Double.self, forKey: .fps) : nil
    durationTicks =
      fields.contains(.durationTicks) ? try fields.decode(Int.self, forKey: .durationTicks) : nil
    clicks = try fields.decode([CaptureClick].self, forKey: .clicks)
    idleSpans =
      fields.contains(.idleSpans) ? try fields.decode([IdleSpan].self, forKey: .idleSpans) : []
    let ticks = 0...9_007_199_254_740_991
    guard schemaVersion == 1, fps.map({ $0.isFinite && $0 > 0 }) ?? true,
      durationTicks.map(ticks.contains) ?? true,
      clicks.allSatisfy({
        ticks.contains($0.tick) && (0...1).contains($0.x) && (0...1).contains($0.y)
      }),
      idleSpans.allSatisfy({
        ticks.contains($0.startTick) && ticks.contains($0.endTick) && $0.startTick < $0.endTick
      })
    else {
      throw DecodingError.dataCorrupted(
        .init(codingPath: decoder.codingPath, debugDescription: "采集事件版本、时刻或坐标无效"))
    }
  }
}

/// 帧回调只保留长静止区间，点击独立排序，允许鼠标与视频回调异步到达。
public struct CaptureEventTimeline {
  private let firstFrameSeconds: Double
  private let fps: Int
  private let threshold: Int
  private var stillSince = 0
  private var gaps: [IdleSpan] = []
  private var clicks: [CaptureClick] = []

  public init(firstFrameSeconds: Double, fps: Int, idleThresholdTicks: Int = 150_000) {
    self.firstFrameSeconds = firstFrameSeconds
    self.fps = max(1, fps)
    self.threshold = max(1, idleThresholdTicks)
  }

  /// 从绝对单调时间独立换算；负偏移收敛为零，不累加浮点帧间隔。
  public func tick(at seconds: Double) -> Int {
    let ticks = ((seconds - firstFrameSeconds) * 60_000).rounded()
    guard ticks.isFinite, ticks > 0, ticks <= 9_007_199_254_740_991 else { return 0 }
    return Int(ticks)
  }

  private var frameTicks: Int { max(1, Int((60_000.0 / Double(fps)).rounded())) }

  /// 保留每次实际画面更新后的一帧，连续重绘的区间不会被当作等待。
  public mutating func changedFrame(at seconds: Double) {
    let tick = tick(at: seconds)
    if tick - stillSince >= threshold {
      gaps.append(IdleSpan(startTick: stillSince, endTick: tick))
    }
    stillSince = max(stillSince, tick + frameTicks)
  }

  public mutating func click(at seconds: Double, point: CGPoint) {
    guard seconds >= firstFrameSeconds, (0...1).contains(point.x), (0...1).contains(point.y) else {
      return
    }
    clicks.append(CaptureClick(tick: tick(at: seconds), x: point.x, y: point.y))
  }

  /// 静止窗口可能直到停止都没有新帧。用实际停止时间封口，每次点击至少保留一帧。
  public func document(endingAt seconds: Double) -> CaptureEventsDocument {
    let end = max(1, tick(at: seconds))
    let ordered = clicks.filter { $0.tick < end }.sorted { $0.tick < $1.tick }
    var candidates = gaps
    if end - stillSince >= threshold {
      candidates.append(IdleSpan(startTick: stillSince, endTick: end))
    }
    var idle: [IdleSpan] = []
    var index = 0
    for gap in candidates {
      var start = gap.startTick
      let stop = min(end, gap.endTick)
      while index < ordered.count, ordered[index].tick < stop {
        let click = ordered[index].tick
        if click - start >= threshold { idle.append(IdleSpan(startTick: start, endTick: click)) }
        start = max(start, click + frameTicks)
        index += 1
      }
      if stop - start >= threshold { idle.append(IdleSpan(startTick: start, endTick: stop)) }
    }
    return CaptureEventsDocument(
      schemaVersion: 1, fps: Double(fps), durationTicks: end, clicks: ordered, idleSpans: idle)
  }
}
