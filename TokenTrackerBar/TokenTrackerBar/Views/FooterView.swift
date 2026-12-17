import SwiftUI

struct FooterView: View {
    var horizontalPadding: CGFloat = 20
    var verticalPadding: CGFloat = 6
    var contentOptionsTitle: String?
    var onContentOptions: (() -> Void)?

    @State private var hoveringDashboard = false
    @State private var hoveringQuit = false

    var body: some View {
        HStack(spacing: 12) {
            Button {
                DashboardPresentationCoordinator.shared.showDashboard()
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "macwindow")
                    Text(Strings.openDashboard)
                }
                    .font(.system(size: 12))
                    .modifier(FontWeightModifier(weight: .medium))
                    .foregroundStyle(hoveringDashboard ? .primary : Color.accentColor)
                    .scaleEffect(hoveringDashboard ? 1.03 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveringDashboard)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .pointingHandCursor()
            .onHover { hovering in
                hoveringDashboard = hovering
            }

            Spacer(minLength: 0)

            if let contentOptionsTitle, let onContentOptions {
                Button(action: onContentOptions) {
                    Label(contentOptionsTitle, systemImage: "slider.horizontal.3")
                        .font(.system(size: 12))
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pointingHandCursor()

                Spacer(minLength: 0)
            }

            Button {
                AppDelegate.requestQuit()
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "power")
                    Text(Strings.quitButton)
                }
                    .font(.system(size: 12))
                    .foregroundStyle(hoveringQuit ? .primary : .secondary)
                    .scaleEffect(hoveringQuit ? 1.03 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveringQuit)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .pointingHandCursor()
            .onHover { hovering in
                hoveringQuit = hovering
            }
        }
        .padding(.horizontal, horizontalPadding)
        .padding(.vertical, verticalPadding)
    }
}
