import Combine
import Foundation

enum MenuBarPopoverSection: String, CaseIterable {
    case companion
    case tasks
    case summary
    case minuteChart
    case limits
    case activity
    case trend
    case models

    var settingKey: String { "menuBarPopover.\(rawValue)" }

    var title: String {
        switch self {
        case .companion: return Strings.menuPopoverCompanion
        case .tasks: return Strings.liveTasks
        case .summary: return Strings.menuPopoverSummary
        case .minuteChart: return Strings.menuPopoverMinuteChart
        case .limits: return Strings.usageLimitsTitle
        case .activity: return Strings.activityTitle
        case .trend: return Strings.trendTitle
        case .models: return Strings.topModelsTitle
        }
    }
}

@MainActor
final class MenuBarPopoverPreferences: ObservableObject {
    static let shared = MenuBarPopoverPreferences()
    private static let defaultsKey = "TokenUsageHiddenPopoverSections"
    private static let chartKey = MenuBarPopoverSection.minuteChart.settingKey

    enum Surface: String, CaseIterable { case standard, solid, glass }
    @Published var surface: Surface {
        didSet { defaults.set(surface.rawValue, forKey: "TokenUsageSurface") }
    }
    static let extraClients = ["zxacode": "ZXA Code"]
    @Published private(set) var hiddenClients: Set<String>
    func setClient(_ id: String, visible: Bool) {
        guard Self.extraClients[id] != nil else { return }
        if visible { hiddenClients.remove(id) } else { hiddenClients.insert(id) }
        defaults.set(hiddenClients.sorted(), forKey: "TokenUsageHiddenClients")
    }

    private let defaults: UserDefaults
    @Published private(set) var hiddenSections: Set<MenuBarPopoverSection>

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        surface = Surface(rawValue: defaults.string(forKey: "TokenUsageSurface") ?? "") ?? .glass
        hiddenClients = Set(defaults.stringArray(forKey: "TokenUsageHiddenClients") ?? [])
        let hidden = defaults.stringArray(forKey: Self.defaultsKey) ?? []
        var sections = Set(hidden.compactMap(MenuBarPopoverSection.init(rawValue:)))
        if !defaults.bool(forKey: Self.chartKey) { sections.insert(.minuteChart) }
        hiddenSections = sections
    }

    func isVisible(_ section: MenuBarPopoverSection) -> Bool {
        !hiddenSections.contains(section)
    }

    func setVisible(_ visible: Bool, for section: MenuBarPopoverSection) {
        guard visible != isVisible(section) else { return }
        var hidden = hiddenSections
        if visible {
            hidden.remove(section)
        } else {
            hidden.insert(section)
        }
        if section == .minuteChart { defaults.set(visible, forKey: Self.chartKey) }
        defaults.set(hidden.subtracting([.minuteChart]).map(\.rawValue).sorted(), forKey: Self.defaultsKey)
        hiddenSections = hidden
    }
}
