import AppKit

enum PersonalEdition {
    static let isEnabled = Bundle.main.object(forInfoDictionaryKey: "TokenUsagePersonalEdition") as? Bool == true
    static let name = "Token usage"

    enum Tool: String, CaseIterable {
        case pet = "/pet-settings"
        case skills = "/skills"
        case ipCheck = "/ip-check"
        case serviceStatus = "/service-status"

        var title: String {
            switch self {
            case .pet: return Strings.menuDesktopPet
            case .skills: return "Skills"
            case .ipCheck: return Strings.personalIPCheck
            case .serviceStatus: return Strings.personalServiceStatus
            }
        }
    }

    static func icon(size: CGFloat) -> NSImage? {
        guard let url = Bundle.main.url(forResource: "TokenUsageIcon", withExtension: "png"),
              let image = NSImage(contentsOf: url) else { return nil }
        image.size = NSSize(width: size, height: size)
        return image
    }
}
