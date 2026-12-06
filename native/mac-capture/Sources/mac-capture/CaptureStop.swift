import Foundation

/// 信号、父进程管道和流错误共享一次停止通知。关闭时释放信号源与 stdin 读取句柄。
final class CaptureStop {
  let events: AsyncStream<Result<Void, Error>>
  private let continuation: AsyncStream<Result<Void, Error>>.Continuation
  private var signals: [DispatchSourceSignal] = []
  private var input: DispatchSourceRead?
  private var pending = Data()

  init() {
    (events, continuation) = AsyncStream.makeStream(of: Result<Void, Error>.self)
    for sig in [SIGINT, SIGTERM] {
      signal(sig, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      source.setEventHandler { [weak self] in self?.finish(.success(())) }
      source.resume()
      signals.append(source)
    }
    let source = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    source.setEventHandler { [weak self] in self?.readInput() }
    source.resume()
    input = source
  }

  private func readInput() {
    var buffer = [UInt8](repeating: 0, count: 256)
    let count = read(STDIN_FILENO, &buffer, buffer.count)
    if count < 0 && errno == EINTR { return }
    if count <= 0 {
      input?.cancel()
      finish(.success(()))
      return
    }
    pending.append(contentsOf: buffer.prefix(count))
    while let newline = pending.firstIndex(of: 10) {
      let line = String(decoding: pending[..<newline], as: UTF8.self)
      pending.removeSubrange(...newline)
      if line == "stop" {
        finish(.success(()))
        return
      }
    }
    if pending.count > 256 { finish(.failure(CaptureFailure("录制控制指令过长"))) }
  }

  func finish(_ result: Result<Void, Error>) {
    continuation.yield(result)
    continuation.finish()
  }

  func close() {
    input?.cancel()
    signals.forEach { $0.cancel() }
    continuation.finish()
  }
}
