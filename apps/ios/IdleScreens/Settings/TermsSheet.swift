import SwiftUI

/// The one-time agreement before this device first posts anything others see
/// (App Review 1.2: users agree to terms with zero tolerance for objectionable
/// content and abusive users). Raised by `AppState.requireTerms()`.
struct TermsSheet: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    private static let rules = [
        "A public channel can be watched by anyone; a private one by anyone holding its key.",
        "No sexual content, hate, harassment, violence or threats, and nothing that targets a real person.",
        "Only post what you have the right to share.",
        "Zero tolerance: objectionable channels and the keys behind them are removed. Reports are reviewed within 24 hours.",
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text("Channels are shared with everyone watching, so a few rules apply.")
                        .font(.body)
                        .foregroundStyle(Color.textSecondary)
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(Self.rules, id: \.self) { rule in
                            Label {
                                Text(rule)
                            } icon: {
                                Image(systemName: "checkmark.circle")
                                    .foregroundStyle(Color.appSuccess)
                            }
                            .font(.body)
                        }
                    }
                    Button("Read the full terms") {
                        if let url = URL(string: Config.baseURL)?.appendingPathComponent("terms") { openURL(url) }
                    }
                    .font(.subheadline.weight(.semibold))
                }
                .padding(24)
                .frame(maxWidth: 560, alignment: .leading)
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    Button {
                        app.termsAccepted = true
                        dismiss()
                    } label: {
                        Text("Agree and continue")
                            .font(.headline)
                            .foregroundStyle(Color.appBackground)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("terms-agree")
                    Button("Not now") { dismiss() }
                        .font(.subheadline)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 12)
                .background(.bar)
            }
            .navigationTitle("Before you post")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}

extension View {
    /// Present the terms from here when a post was refused for want of them.
    /// Applied at the root and inside every sheet or screen that can post:
    /// SwiftUI only presents a sheet from the topmost presented view, so a
    /// root-level sheet alone would stay silent under the composer. Of those
    /// on screen, only the latest presents (`AppState.termsPromptGate`).
    func termsGate() -> some View { modifier(TermsGate()) }
}

private struct TermsGate: ViewModifier {
    @Environment(AppState.self) private var app
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: Binding(
                get: { app.termsPromptShown && app.termsPromptGate == id },
                set: { if !$0, app.termsPromptGate == id { app.termsPromptShown = false } }
            )) { TermsSheet() }
            .onAppear { if !app.termsGates.contains(id) { app.termsGates.append(id) } }
            .onDisappear { app.termsGates.removeAll { $0 == id } }
    }
}
