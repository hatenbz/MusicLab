// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "MusicLab",
    platforms: [
        .iOS(.v26),
        .macOS(.v14),
    ],
    products: [
        // An xtool project should contain exactly one library product,
        // representing the main app.
        .library(
            name: "MusicLab",
            targets: ["MusicLab"]
        ),
        .library(
            name: "MusicLabWidgets",
            targets: ["MusicLabWidgets"]
        ),
    ],
    targets: [
        .target(
            name: "MusicLabCore"
        ),
        .target(
            name: "MusicLabActivity"
        ),
        .target(
            name: "MusicLab",
            dependencies: ["MusicLabCore", "MusicLabActivity"]
        ),
        .target(
            name: "MusicLabWidgets",
            dependencies: ["MusicLabActivity"]
        ),
        .testTarget(
            name: "MusicLabCoreTests",
            dependencies: ["MusicLabCore"]
        ),
    ]
)
