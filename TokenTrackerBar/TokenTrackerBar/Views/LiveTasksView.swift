import SwiftUI

private struct LiveCompanion: View {
    @State private var frame: NSImage?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Group {
            if let image = frame ?? StatusBarController.currentMenuBarIcon {
                Image(nsImage: image)
                    .renderingMode(.template)
                    .resizable()
                    .interpolation(.none)
                    .scaledToFit()
                    .foregroundColor(scheme == .dark ? .white : .black)
            }
        }
        .frame(width: 40, height: 40)
        .onAppear { frame = StatusBarController.currentMenuBarIcon }
        .onReceive(NotificationCenter.default.publisher(for: .menuBarIconFrameUpdated)) { event in
            frame = event.object as? NSImage
        }
        .accessibilityHidden(true)
    }
}

struct LiveHeader: View {
    let refresh: () -> Void
    var body: some View {
        HStack(spacing: 10) {
            LiveCompanion()
            Spacer()
            Button(action: refresh) { Image(systemName: "arrow.triangle.2.circlepath") }
                .padding(.trailing, 8)
            Button { DashboardWindowController.shared.showPage(at: "/widgets") } label: {
                Image(systemName: "gearshape")
            }
        }
        .buttonStyle(.plain)
        .font(.system(size: 16, weight: .medium))
        .padding(.horizontal, 20).frame(height: 46)
    }
}

private var chinese: Bool { NativeLocalization.currentResolvedLocale.hasPrefix("zh") }

struct LiveTasksView: View {
    let tasks: [LiveTask]
    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private func label(_ state: String) -> String {
        if !chinese { return state.capitalized }
        return ["thinking": "正在思考", "editing": "正在编辑文件", "reading": "正在读取文件",
                "testing": "正在运行测试", "running": "正在执行命令", "searching": "正在搜索",
                "waiting": "等待你的授权", "responding": "正在生成回复", "completed": "已完成",
                "failed": "执行失败", "interrupted": "已中断"][state] ?? "状态暂不可用"
    }

    @ViewBuilder private func icon(_ task: LiveTask) -> some View {
        if let name = LimitsSettingsStore.iconNames[task.client], let image = NSImage(named: name) {
            Image(nsImage: image).resizable().scaledToFit()
        } else if task.client == "zxacode", let url = Bundle.main.resourceURL?
            .appendingPathComponent("EmbeddedServer/tokentracker/dashboard/dist/brand-logos/zxacode.svg"),
            let image = NSImage(contentsOf: url) {
            Image(nsImage: image).resizable().scaledToFit()
        } else {
            Image(systemName: "terminal").font(.title3)
        }
    }

    private func row(_ task: LiveTask) -> some View {
        Button { task.open() } label: {
            HStack(alignment: .top, spacing: 10) {
                icon(task).frame(width: 23, height: 23)
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(task.name).font(.system(size: 14, weight: .semibold))
                        if let project = task.project, !project.isEmpty {
                            Text("/  " + project).foregroundStyle(.secondary).truncationMode(.middle)
                        }
                        Spacer()
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(task.elapsed(at: context.date) ?? "").monospacedDigit()
                        }.fixedSize()
                    }
                    HStack(spacing: 6) {
                        if task.status == "waiting" {
                            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange)
                        } else {
                            Circle().fill(task.finished ? (task.status == "failed" ? Color.red : .secondary) : .blue)
                                .frame(width: 7, height: 7)
                        }
                        Text(label(task.status)).foregroundColor(task.status == "waiting" ? .orange : .primary)
                        Spacer(minLength: 4)
                        if task.tokens > 0 {
                            Text(TokenFormatter.formatCompact(task.tokens) + " tokens").foregroundStyle(.secondary)
                        }
                        if let cost = task.cost {
                            Text(String(format: "·  $%.2f", cost)).foregroundStyle(.secondary)
                        }
                    }.font(.system(size: 12)).monospacedDigit()
                    if task.model != nil || task.channel != nil {
                        Text([task.model, task.channel].compactMap { $0 }.joined(separator: "  ·  "))
                            .font(.caption).foregroundStyle(.secondary).truncationMode(.middle)
                    }
                }
            }
            .lineLimit(1).padding(.vertical, 10).contentShape(Rectangle())
        }.buttonStyle(.plain).pointingHandCursor()
    }

    var body: some View {
        VStack(spacing: 0) {
            Divider().padding(.bottom, 12)
            HStack {
                Text(Strings.liveTasks).font(.system(size: 14, weight: .semibold))
                Spacer()
                let count = tasks.filter(\.running).count
                Text(chinese ? "\(count) 个运行中" : "\(count) running").foregroundStyle(.secondary)
            }.padding(.bottom, 4)
            ForEach(Array(tasks.prefix(expanded ? tasks.count : 3))) { task in
                if task.id != tasks.first?.id { Divider().padding(.leading, 33).opacity(0.6) }
                row(task).transition(.opacity)
            }
            if tasks.count > 3 {
                Button {
                    expanded.toggle()
                } label: {
                    Text(expanded ? (chinese ? "收起" : "Collapse") :
                        (chinese ? "展开其余 \(tasks.count - 3) 个任务" : "Show \(tasks.count - 3) more"))
                }.buttonStyle(.plain).foregroundStyle(.secondary).padding(.bottom, 8)
            }
            Divider().padding(.top, 4)
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: expanded)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: tasks.map(\.id))
    }
}

struct LiveSummary: View {
    let tokens: String
    let cost: String
    let metrics: [String: String]

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.system(size: 22, weight: .semibold, design: .rounded))
                .lineLimit(1).minimumScaleFactor(0.65)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        VStack(spacing: 15) {
            HStack(spacing: 16) {
                metric(chinese ? "今日用量" : "Today", tokens)
                Divider().frame(height: 36)
                metric(chinese ? "今日费用" : "Cost today", cost)
                if let balance = metrics["routeBalance"], balance != "—" {
                    Divider().frame(height: 36)
                    metric(chinese ? "API 余额" : "API balance", balance)
                }
            }
            if let bins = metrics["minuteBins"], let stamp = Double(metrics["minuteStamp"] ?? "") {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let shift = min(60, max(0, Int(context.date.timeIntervalSince1970 - stamp / 1000)))
                    let values = bins.split(separator: ",").compactMap { Int($0) }.dropFirst(shift) + Array(repeating: 0, count: shift)
                    let peak = CGFloat(max(1, values.max() ?? 0))
                    VStack(spacing: 8) {
                        HStack {
                            Text(chinese ? "Codex 近一分钟" : "Codex · last minute").foregroundStyle(.secondary)
                            Spacer()
                            Text(TokenFormatter.formatCompact(values.reduce(0, +)) + " tokens")
                        }.font(.caption)
                        HStack(alignment: .bottom, spacing: 3) {
                            ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                                Capsule().fill(Color.blue.opacity(value > 0 ? 0.85 : 0.28))
                                    .frame(height: 3 + 30 * CGFloat(value) / peak)
                            }
                        }.frame(height: 33, alignment: .bottom)
                    }
                }
            }
            Divider()
        }
    }
}
