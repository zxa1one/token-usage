import Foundation

enum Constants {
    private static let portLock = NSLock()
    private static var managedServerPort: Int?

    // The Native QA profile wins first: a QA build also compiles as Debug, so
    // the variant branch below would otherwise hijack its port.
    #if TOKENTRACKER_NATIVE_QA
    static let preferredServerPort = NativeQAProfile.current?.baseURL.port ?? 7680
    // Dev variant (Debug config) serves on 7681 so it can coexist with the
    // production app's 7680 server without killing each other (dev spec §4-1).
    #elseif DEBUG
    static let preferredServerPort = 7681
    #else
    static let preferredServerPort = 7680
    #endif
    static var serverPort: Int { portLock.withLock { managedServerPort ?? preferredServerPort } }
    static var serverBaseURL: String {
        #if TOKENTRACKER_NATIVE_QA
        if let origin = NativeQAProfile.current?.origin { return origin }
        #endif
        return "http://localhost:\(serverPort)"
    }

    static func setManagedServerPort(_ port: Int) {
        portLock.withLock { managedServerPort = port }
    }
    static let autoRefreshInterval: TimeInterval = 300
    static let healthCheckInterval: TimeInterval = 30
    static let maxHeatmapWeeks = 52
}
