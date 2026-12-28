import Foundation

// MARK: - Transport

/// Pluggable HTTP transport so clients can be mocked in tests. Its own file so
/// the widget extension can share PairClient without the MCP client.
protocol HTTPTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// What a person reads when the server refuses or fails. The server's own
/// words are written for agents and logs (argument names, JSON, HTML error
/// pages), so they stay in the error's associated values and never reach a
/// screen. Here because the widget extension shares PairClient.
enum ServerErrorText {
    static let generic = "Something went wrong. Try again in a moment."
    static let unreadable = "The server sent something this app couldn't read. Try again in a moment."

    static func forStatus(_ status: Int) -> String {
        switch status {
        case 401, 403: "This device doesn't have access to that."
        case 404, 410: "That's no longer there."
        case 429: "Too many requests just now. Wait a minute, then try again."
        case 500...: "The server is having trouble. Try again in a moment."
        default: generic
        }
    }
}

struct URLSessionTransport: HTTPTransport {
    let session: URLSession = .shared

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        return (data, http)
    }
}
