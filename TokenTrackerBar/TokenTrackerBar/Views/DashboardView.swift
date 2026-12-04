import SwiftUI

struct DashboardView: View {
    @ObservedObject var viewModel: DashboardViewModel
    @ObservedObject var serverManager: ServerManager
    var maximumHeight: CGFloat
    var onHeightChange: (CGFloat) -> Void
    @ObservedObject private var localization = LocalizationObserver.shared
    @ObservedObject private var displayPreferences = MenuBarPopoverPreferences.shared
    @State private var editingContents = false
    @State private var reportHeight: CGFloat?

    private var showsReportSections: Bool {
        MenuBarPopoverSection.allCases.contains { $0 != .companion && shows($0) }
    }

    private var preferredHeight: CGFloat {
        guard PersonalEdition.isEnabled else { return maximumHeight }
        if editingContents { return min(maximumHeight, 278) }
        let chromeHeight: CGFloat = shows(.companion) ? 113 : 41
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
                    ClawdCompanionView(viewModel: viewModel)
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
        .modifier(PopoverSurfaceBackground())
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
        if shows(.summary) {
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
            VStack(alignment: .leading, spacing: 10) {
                Text(Strings.menuPopoverContent)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)

                ForEach(MenuBarPopoverSection.allCases, id: \.self) { section in
                    Toggle(section.title, isOn: Binding(
                        get: { displayPreferences.isVisible(section) },
                        set: { visible in
                            displayPreferences.setVisible(visible, for: section)
                            NativeBridge.shared.pushSettings()
                        }
                    ))
                    .toggleStyle(.switch)
                    .controlSize(.small)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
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
    func body(content: Content) -> some View {
        if #available(macOS 26, *) {
            content
        } else {
            content.background(.regularMaterial)
        }
    }
}
