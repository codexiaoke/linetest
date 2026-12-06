// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "MacCapture",
  platforms: [.macOS(.v14)],
  products: [.executable(name: "mac-capture", targets: ["mac-capture"])],
  targets: [
    .target(name: "MacCaptureCore"),
    .executableTarget(name: "mac-capture", dependencies: ["MacCaptureCore"]),
    .testTarget(name: "MacCaptureTests", dependencies: ["MacCaptureCore", "mac-capture"]),
  ]
)
