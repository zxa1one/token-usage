import AppKit
import Combine
import UserNotifications

struct LiveTask: Codable, Identifiable, Equatable {
    let id: String
    let client: String
    let project: String?
    let model: String?
    let thread: String?
    let channel: String?
    let start: Double?
    let updated: Double
    let status: String
    let tokens: Int
    let cost: Double?
    let cloud: Bool?

    var name: String {
        switch client {
        case "claude": return "Claude Code"
        case "deepseek": return "DeepSeek Harness"
        case "zxacode": return "ZXA Code"
        default: return LimitsSettingsStore.displayNames[client] ?? client
        }
    }

    var finished: Bool { ["failed", "completed", "interrupted"].contains(status) }
    var recentActivity: Bool { status == "recent" }
    var running: Bool { !finished && !recentActivity && status != "waiting" && status != "unknown" }
    var priority: Int { status == "waiting" ? 0 : finished ? 2 : 1 }
    var updatedAt: Date { Date(timeIntervalSince1970: updated / 1000) }
    var expiry: Date { updatedAt.addingTimeInterval(recentActivity ? 600 : finished ? 15 : 3600) }

    func elapsed(at now: Date) -> String? {
        guard let start else { return nil }
        let seconds = max(0, Int((finished ? updatedAt : now).timeIntervalSince1970 - start / 1000))
        return String(format: "%02d:%02d", seconds / 60, seconds % 60)
    }

    @MainActor func open() {
        let workspace = NSWorkspace.shared
        if client == "codex", let thread, UUID(uuidString: thread) != nil,
           let url = URL(string: "codex://threads/" + thread), workspace.open(url) { return }
        if client == "codex", let url = workspace.urlForApplication(withBundleIdentifier: "com.openai.codex") {
            workspace.open(url)
            return
        }
        let apps = ["codex": "Codex", "claude": "Claude", "zxacode": "ZXA Code",
                    "antigravity": "Antigravity", "cursor": "Cursor", "deepseek": "DeepSeek", "gemini": "Gemini"]
        if let app = apps[client] {
            for folder in FileManager.default.urls(for: .applicationDirectory, in: [.localDomainMask, .userDomainMask]) {
                let url = folder.appendingPathComponent(app + ".app")
                if FileManager.default.fileExists(atPath: url.path), workspace.open(url) { return }
            }
        }
        DashboardWindowController.shared.showPage(at: "/sessions")
    }
}

@MainActor
final class LiveMonitor: ObservableObject {
    static let shared = LiveMonitor()
    private let file = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".tokentracker/tracker/live-tasks.json")
    private lazy var watcher = QueueActivityMonitor(queueURL: file, publishInitialState: true)
    private var cancellables = Set<AnyCancellable>()
    private var expiryTimer: Timer?
    private var durationTimer: Timer?
    private var records = [LiveTask]()
    private var lastActivity = Date()
    private var notified = Set<String>()
    private var completionNames = [String]()
    private var completionTimer: Timer?
    private var lowBalance = false
    private static let historyKey = "TokenUsageRecentTasks"
    @Published private(set) var history = (UserDefaults.standard.data(forKey: historyKey)
        .flatMap { try? JSONDecoder().decode([LiveTask].self, from: $0) }) ?? []

    static let alerts = ["waiting", "failed", "completed", "balance", "stalled"]
    static func enabled(_ id: String) -> Bool {
        UserDefaults.standard.object(forKey: "monitorAlert." + id) as? Bool ?? ["waiting", "failed"].contains(id)
    }

    func balanceChanged(_ low: Bool) {
        defer { lowBalance = low }
        if low && !lowBalance && Self.enabled("balance") {
            NativeBridge.shared.postNotification(title: "Token usage",
                body: NativeLocalization.usesChinese ? "API 余额低于提醒阈值" : "Low API balance",
                identifier: "monitor.balance")
        }
    }

    private func notice(_ task: LiveTask, event: String) {
        let key = task.id + event + String(task.updated)
        guard Self.enabled(event), notified.insert(key).inserted else { return }
        let front = NSWorkspace.shared.frontmostApplication?.localizedName?.lowercased() ?? ""
        if !front.isEmpty && task.name.lowercased().hasPrefix(front) { return }
        let zh = NativeLocalization.usesChinese
        if event == "completed" {
            completionNames.append(task.name)
            guard completionTimer == nil else { return }
            completionTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    let count = self.completionNames.count
                    let names = Set(self.completionNames).sorted().joined(separator: " · ")
                    self.completionNames.removeAll()
                    self.completionTimer = nil
                    guard Self.enabled("completed") else { return }
                    NativeBridge.shared.postNotification(title: names,
                        body: zh ? "\(count) 个任务已完成" : "\(count) tasks completed", identifier: nil)
                }
            }
            return
        }
        let messages = ["waiting": zh ? "等待你的授权" : "Approval needed",
                        "failed": zh ? "执行失败" : "Task failed",
                        "stalled": zh ? "已 10 分钟没有新的任务事件" : "No task events for 10 minutes"]
        guard let message = messages[event] else { return }
        NativeBridge.shared.postNotification(title: task.name, body: message, identifier: key)
    }

    private func remember(_ next: [LiveTask]) {
        let finished = next.filter(\.finished)
        guard !finished.isEmpty else { return }
        let ids = Set(finished.map(\.id))
        let merged = Array((finished + history.filter { !ids.contains($0.id) }).prefix(30))
        guard history != merged else { return }
        history = merged
        UserDefaults.standard.set(try? JSONEncoder().encode(merged), forKey: Self.historyKey)
    }
    @Published private(set) var tasks = [LiveTask]()
    var onChange: (() -> Void)?
    var onDurationTick: (() -> Void)?
    var running: [LiveTask] { tasks.filter(\.running) }

    func start() {
        watcher.onActivity = { [weak self] in self?.reload() }
        watcher.start()
        LimitsSettingsStore.shared.preferencesDidChange
            .receive(on: RunLoop.main).sink { [weak self] _ in self?.refresh() }.store(in: &cancellables)
        MenuBarPopoverPreferences.shared.objectWillChange
            .receive(on: RunLoop.main).sink { [weak self] _ in self?.refresh() }.store(in: &cancellables)
        NotificationCenter.default.publisher(for: .nativeSettingsChanged)
            .receive(on: RunLoop.main).sink { [weak self] _ in self?.refresh() }.store(in: &cancellables)
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)
            .receive(on: RunLoop.main).sink { [weak self] _ in self?.rescan() }.store(in: &cancellables)
        refresh()
    }

    func metric(_ metric: MenuBarDisplayMetric) -> String {
        if metric == .taskCount { return String(running.count) }
        return running.filter { $0.start != nil }.min { ($0.start ?? 0) < ($1.start ?? 0) }?.elapsed(at: Date()) ?? "—"
    }

    var pose: String {
        if tasks.contains(where: { $0.status == "waiting" }) { return "waiting" }
        if running.contains(where: { $0.status != "thinking" }) { return "running" }
        if !running.isEmpty { return "thinking" }
        if tasks.contains(where: { $0.status == "failed" }) { return "failed" }
        if tasks.contains(where: { $0.status == "completed" && -$0.updatedAt.timeIntervalSinceNow < 1 }) { return "completed" }
        if tasks.contains(where: { $0.recentActivity && -$0.updatedAt.timeIntervalSinceNow < 12 }) { return "thinking" }
        return -lastActivity.timeIntervalSinceNow >= 600 ? "sleeping" : "idle"
    }

    private var scanning = false
    func rescan() {
        reload()
        guard !scanning else { return }
        scanning = true
        Task {
            defer { scanning = false }
            try? await APIClient.shared.refreshLiveTasks()
            reload()
        }
    }

    func reload() {
        guard let data = try? Data(contentsOf: file),
              let rows = try? JSONDecoder().decode([LiveTask].self, from: data) else { return }
        records = rows
        refresh()
    }

    private func refresh() {
        let now = Date()
        let hidden = LimitsSettingsStore.shared.hiddenProviders.union(MenuBarPopoverPreferences.shared.hiddenClients)
        let next = records.filter { $0.expiry > now && !hidden.contains($0.client) }.sorted {
            $0.priority != $1.priority ? $0.priority < $1.priority : $0.updated > $1.updated
        }
        remember(next)
        notified = notified.filter { key in next.contains { key.hasPrefix($0.id) } }
        for task in next where now.timeIntervalSince(task.updatedAt) < 8 {
            notice(task, event: task.status)
        }
        if next != tasks {
            if !next.isEmpty { lastActivity = now }
            tasks = next
        }
        onChange?()
        expiryTimer?.invalidate()
        var deadlines = next.map(\.expiry)
        for task in next where task.recentActivity {
            let feedbackEnd = task.updatedAt.addingTimeInterval(12)
            if feedbackEnd > now { deadlines.append(feedbackEnd) }
        }
        for task in next where task.running && Self.enabled("stalled") {
            let threshold = task.updatedAt.addingTimeInterval(600)
            if threshold > now { deadlines.append(threshold) }
            else { notice(task, event: "stalled") }
        }
        if pose == "completed" { deadlines.append(now.addingTimeInterval(1)) }
        if next.isEmpty && pose != "sleeping" { deadlines.append(lastActivity.addingTimeInterval(600)) }
        if let first = deadlines.min() {
            expiryTimer = Timer.scheduledTimer(withTimeInterval: max(0.05, first.timeIntervalSinceNow), repeats: false) { [weak self] _ in
                Task { @MainActor in self?.refresh() }
            }
        }
        let ticking = !running.isEmpty && MenuBarDisplayPreferences.read().contains("taskDuration")
        if !ticking {
            durationTimer?.invalidate()
            durationTimer = nil
        } else if durationTimer == nil {
            durationTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.onDurationTick?() }
            }
        }
    }
}
