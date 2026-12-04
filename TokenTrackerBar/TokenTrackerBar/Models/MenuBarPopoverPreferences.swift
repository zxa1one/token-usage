import Combine
import Foundation

enum MenuBarPopoverSection: String, CaseIterable {
    case companion
    case summary
    case limits
    case activity
    case trend
    case models

    var settingKey: String { "menuBarPopover.\(rawValue)" }

    var title: String {
        switch self {
        case .companion: return Strings.menuPopoverCompanion
        case .summary: return Strings.menuPopoverSummary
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

    private let defaults: UserDefaults
    @Published private(set) var hiddenSections: Set<MenuBarPopoverSection>

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let hidden = defaults.stringArray(forKey: Self.defaultsKey) ?? []
        hiddenSections = Set(hidden.compactMap(MenuBarPopoverSection.init(rawValue:)))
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
        defaults.set(hidden.map(\.rawValue).sorted(), forKey: Self.defaultsKey)
        hiddenSections = hidden
    }
}
