import SwiftUI

struct DashboardView: View {
    @ObservedObject var viewModel: DashboardViewModel
    @ObservedObject var serverManager: ServerManager
    var maximumHeight: CGFloat
    var onHeightChange: (CGFloat) -> Void
    @ObservedObject private var localization = LocalizationObserver.shared
    @ObservedObject private var displayPreferences = MenuBarPopoverPreferences.shared
    @ObservedObject private var monitor = LiveMonitor.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var live: Bool { PersonalEdition.isEnabled && shows(.tasks) && !monitor.tasks.isEmpty }
    @State private var editingContents = false
    @State private var reportHeight: CGFloat?

    private var showsReportSections: Bool {
        live || MenuBarPopoverSection.allCases.contains { $0 != .companion && $0 != .tasks && $0 != .minuteChart && shows($0) }
    }

    private var preferredHeight: CGFloat {
        guard PersonalEdition.isEnabled else { return maximumHeight }
        if editingContents { return min(maximumHeight, monitor.history.isEmpty ? 364 : 408) }
        let chromeHeight: CGFloat = shows(.companion) ? 105 : 41
        let reportReady = serverManager.isServerRunning &&
            (viewModel.summary != nil || (!viewModel.isSyncing && !viewModel.isLoading))
        if !reportReady { return min(maximumHeight, chromeHeight + 156) }
        if !showsReportSections { return chromeHeight }
        return min(maximumHeight, chromeHeight + (reportHeight ?? maximumHeight))
    }

    private func shows(_ section: MenuBarPopoverSection) -> Bool {
        !PersonalEdition.isEnabled || displayPreferences.isVisible(section)
    }

    var body: some View {
        VStack(spacing: 0) {
            if editingContents {
                contentOptions
            } else {
                if shows(.companion) {
                    ClawdCompanionView(viewModel: viewModel, taskPose: monitor.pose)
                }
                report
            }

            Divider()
            FooterView(
                contentOptionsTitle: PersonalEdition.isEnabled
                    ? (editingContents ? Strings.menuPopoverDone : Strings.menuPopoverContent)
                    : nil,
                onContentOptions: { editingContents.toggle() }
            )
        }
        .frame(height: preferredHeight)
        .modifier(PopoverSurfaceBackground(surface: PersonalEdition.isEnabled ? displayPreferences.surface : .glass))
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: live)
        .onAppear { onHeightChange(preferredHeight) }
        .onChange(of: preferredHeight, perform: onHeightChange)
        .onChange(of: viewModel.isPopoverVisible) { visible in
            if !visible { editingContents = false }
        }
        .id(localization.revision)
    }

    @ViewBuilder
    private var report: some View {
        switch serverManager.status {
        case .idle, .starting:
            ServerStartingView()
        case .running:
            if viewModel.isSyncing && viewModel.summary == nil {
                syncingView
            } else if viewModel.isLoading && viewModel.summary == nil {
                loadingView
            } else if showsReportSections {
                usageReport
            }
        case .failed(let message):
            ServerOfflineView(message: message) {
                await serverManager.retry()
                if serverManager.isServerRunning {
                    DashboardWindowController.shared.reload()
                    await viewModel.loadAll()
                }
            }
        }
    }

    private var usageReport: some View {
        ScrollView(.vertical, showsIndicators: false) {
            if PersonalEdition.isEnabled {
                VStack(spacing: 16) { usageSections }
                    .padding(.horizontal, 20)
                    .padding(.top, 4)
                    .padding(.bottom, 12)
                    .background {
                        GeometryReader { geometry in
                            Color.clear.preference(key: UsageReportHeightKey.self, value: geometry.size.height)
                        }
                    }
            } else {
                LazyVStack(spacing: 16) { usageSections }
                    .padding(.horizontal, 20)
                    .padding(.top, 4)
                    .padding(.bottom, 12)
            }
        }
        .onPreferenceChange(UsageReportHeightKey.self) { height in
            if height > 0 { reportHeight = ceil(height) }
        }
    }

    @ViewBuilder
    private var usageSections: some View {
        if live {
            LiveTasksView(tasks: monitor.tasks).transition(.opacity)
        }
        if live && shows(.summary) {
            LiveSummary(tokens: TokenFormatter.formatCompact(viewModel.todayTokens),
                        cost: viewModel.todayCost, metrics: viewModel.todaySummary?.routeMetrics ?? [:])
        } else if shows(.summary) {
            SummaryCardsView(
                todayTokens: viewModel.todayTokens,
                todayCost: viewModel.todayCost,
                last7dTokens: viewModel.last7dTokens,
                last7dActiveDays: viewModel.last7dActiveDays,
                last30dTokens: viewModel.last30dTokens,
                last30dAvgPerDay: viewModel.last30dAvgPerDay,
                totalTokens: viewModel.totalTokens,
                totalCost: viewModel.totalCost
            )
        }
        if live && shows(.minuteChart), let metrics = viewModel.todaySummary?.routeMetrics {
            MinuteUsageChart(metrics: metrics)
        }
        if shows(.limits) {
            UsageLimitsView(limits: viewModel.usageLimits, subscriptions: viewModel.subscriptions)
        }
        if shows(.activity) {
            ActivityHeatmapView(heatmap: viewModel.heatmap, showsTransientLocalData: viewModel.activityShowsTransientLocalData)
        }
        if shows(.trend) {
            UsageTrendChartWrapper(
                daily: viewModel.daily,
                monthly: viewModel.monthly,
                hourly: viewModel.hourly,
                period: $viewModel.period,
                onPeriodChange: { viewModel.switchPeriod($0) }
            )
        }
        if shows(.models) {
            TopModelsView(models: viewModel.topModels)
        }
    }

    private var contentOptions: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 0) {
                Text(Strings.menuPopoverContent)
                    .font(.system(size: 13, weight: .semibold))
                    .frame(height: 30)
                    .accessibilityAddTraits(.isHeader)

                ForEach(MenuBarPopoverSection.allCases, id: \.self) { section in
                    if section == .summary || section == .activity {
                        Divider().padding(.vertical, 4)
                    }
                    HStack {
                        Text(section.title).accessibilityHidden(true)
                        Spacer()
                        Toggle(section.title, isOn: Binding(
                            get: { displayPreferences.isVisible(section) },
                            set: { visible in
                                displayPreferences.setVisible(visible, for: section)
                                NativeBridge.shared.pushSettings()
                            }
                        ))
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.small)
                    }
                    .font(.system(size: 13))
                    .frame(height: 32)
                }
                if PersonalEdition.isEnabled && !monitor.history.isEmpty {
                    Divider().padding(.vertical, 8)
                    DisclosureGroup(NativeLocalization.usesChinese ? "最近任务" : "Recent tasks") {
                        ForEach(monitor.history) { task in
                            Button { task.open() } label: {
                                HStack {
                                    Text(task.name).bold()
                                    Text(task.project ?? "").lineLimit(1)
                                    Spacer()
                                    if task.tokens > 0 { Text(TokenFormatter.formatCompact(task.tokens)) }
                                    Text(task.updatedAt, style: .time)
                                }.font(.caption).padding(.vertical, 3)
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 9)
        }
    }

    private var syncingView: some View {
        VStack(spacing: 10) {
            Spacer()
            ProgressView()
                .controlSize(.regular)
            Text(Strings.syncingUsageData)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(Strings.syncingFirstLaunchHint)
                .font(.caption2)
                .foregroundStyle(.tertiary)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    private var loadingView: some View {
        VStack(spacing: 10) {
            Spacer()
            ProgressView()
                .controlSize(.regular)
            Text(Strings.loadingData)
                .font(.caption)
                .foregroundStyle(.tertiary)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}

private struct UsageReportHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

/// Popover backdrop. On macOS 26+ the content stays transparent so the system
/// `NSPopover` chrome's automatic Liquid Glass shows through (the popover hosts the
/// content over `NSGlassEffectView` — see `StatusBarController.setupPopover`). Older
/// systems keep the classic `.regularMaterial`.
private struct PopoverSurfaceBackground: ViewModifier {
    let surface: MenuBarPopoverPreferences.Surface
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        if surface == .solid || reduceTransparency {
            content.background(Color(nsColor: .windowBackgroundColor))
        } else if surface == .standard {
            content.background(.ultraThinMaterial)
        } else if #available(macOS 26, *) {
            content
        } else {
            content.background(.ultraThinMaterial)
        }
    }
}
