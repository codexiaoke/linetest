import XCTest

@testable import MacCaptureCore

final class CaptureCoreTests: XCTestCase {
  func testMovedWindowAcrossScreens() {
    let point = CoordinateMapper.quartzPoint(
      fromAppKit: CGPoint(x: -300, y: 1000), primaryHeight: 900)
    XCTAssertEqual(point, CGPoint(x: -300, y: -100))
    XCTAssertEqual(
      CoordinateMapper.normalized(
        point, in: CGRect(x: -400, y: -160, width: 400, height: 120), occluded: false),
      CGPoint(x: 0.25, y: 0.5))
    XCTAssertNil(
      CoordinateMapper.normalized(
        point, in: CGRect(x: 0, y: 0, width: 400, height: 120), occluded: false))
  }

  func testOcclusionAndEdges() {
    let rect = CGRect(x: 10, y: 10, width: 20, height: 20)
    XCTAssertNil(CoordinateMapper.normalized(rect.origin, in: rect, occluded: true))
    XCTAssertEqual(CoordinateMapper.normalized(rect.origin, in: rect, occluded: false), .zero)
    XCTAssertNil(CoordinateMapper.normalized(CGPoint(x: 30, y: 10), in: rect, occluded: false))
    XCTAssertNil(CoordinateMapper.normalized(.zero, in: .zero, occluded: false))
  }

  func testAbsoluteClockAndCodec() throws {
    var timeline = CaptureEventTimeline(firstFrameSeconds: 1234.5, fps: 30)
    XCTAssertEqual(timeline.tick(at: 1234), 0)
    XCTAssertEqual(timeline.tick(at: 1234.5 + 1001.0 / 24000), 2503)
    timeline.click(at: 1234.4, point: .zero)
    timeline.click(at: 1235, point: CGPoint(x: 0.5, y: 1))
    let document = timeline.document(endingAt: 1236)
    let bytes = try JSONEncoder().encode(document)
    XCTAssertEqual(try JSONDecoder().decode(CaptureEventsDocument.self, from: bytes), document)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    XCTAssertEqual(
      Set(json.keys), ["schemaVersion", "fps", "durationTicks", "clicks", "idleSpans"])
    XCTAssertEqual(document.durationTicks, 90000)
    XCTAssertEqual(document.clicks.map(\.tick), [30000])
  }

  func testDecodeLegacyDocumentAndRejectInvalidEvents() throws {
    let decoder = JSONDecoder()
    let old = try decoder.decode(CaptureEventsDocument.self, from: Data(#"{"clicks":[]}"#.utf8))
    XCTAssertEqual(old.schemaVersion, 1)
    XCTAssertTrue(old.idleSpans.isEmpty)
    XCTAssertNil(old.durationTicks)
    for json in [
      #"{"schemaVersion":2,"clicks":[]}"#, #"{"clicks":[{"tick":1,"x":2,"y":1}]}"#,
      #"{"clicks":[],"idleSpans":[{"startTick":20,"endTick":20}]}"#,
    ] {
      XCTAssertThrowsError(try decoder.decode(CaptureEventsDocument.self, from: Data(json.utf8)))
    }
  }

  func testExactlyThresholdAndTrailingStill() {
    let timeline = CaptureEventTimeline(firstFrameSeconds: 17, fps: 30)
    XCTAssertTrue(timeline.document(endingAt: 19.4999).idleSpans.isEmpty)
    XCTAssertEqual(
      timeline.document(endingAt: 19.5).idleSpans, [IdleSpan(startTick: 0, endTick: 150000)])
  }

  func testAnimationAndLateClicksSplitSilence() {
    var timeline = CaptureEventTimeline(firstFrameSeconds: 1, fps: 30)
    for i in 0...3 { timeline.changedFrame(at: Double(1 + i)) }
    timeline.changedFrame(at: 14)
    timeline.click(at: 11, point: .zero)
    timeline.click(at: 7, point: .zero)
    let result = timeline.document(endingAt: 18)
    XCTAssertEqual(result.clicks.map(\.tick), [360000, 600000])
    XCTAssertEqual(
      result.idleSpans,
      [
        IdleSpan(startTick: 182000, endTick: 360000), IdleSpan(startTick: 362000, endTick: 600000),
        IdleSpan(startTick: 602000, endTick: 780000),
        IdleSpan(startTick: 782000, endTick: 1_020_000),
      ])
  }
}
