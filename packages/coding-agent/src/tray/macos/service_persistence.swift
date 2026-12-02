import Darwin
import Foundation

// Atomic mode-0600 file persistence for service autostart state, tray enablement, and mirrored
// LaunchAgent plists. Foundation-only so it can be exercised directly by the Swift unit harness.

enum ServicePersistence {
    static func isTrayEnabled(agentDir: String) -> Bool {
        let configPath = agentDir + "/code-rag.json"
        if let data = try? Data(contentsOf: URL(fileURLWithPath: configPath)),
           let json = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any],
           (json["enableTray"] as? Bool) == false {
            return false
        }
        let settingsPath = agentDir + "/settings.json"
        if let data = try? Data(contentsOf: URL(fileURLWithPath: settingsPath)),
           let json = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any],
           (json["enableIndexingTray"] as? Bool) == false {
            return false
        }
        return true
    }

    static func readServiceEnabled(agentDir: String) -> Bool? {
        let configPath = agentDir + "/code-rag.json"
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: configPath)),
              let json = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any] else {
            return nil
        }
        return json["serviceEnabled"] as? Bool
    }

    static func setServiceEnabled(_ enabled: Bool?, agentDir: String) {
        updateJsonObjectFile(atPath: agentDir + "/code-rag.json", agentDir: agentDir) { json in
            if let enabled = enabled {
                json["serviceEnabled"] = enabled
            } else {
                json.removeValue(forKey: "serviceEnabled")
            }
        }
    }

    static func updatePlistAutostart(enabled: Bool, plistPath: String) {
        guard FileManager.default.fileExists(atPath: plistPath),
              let data = try? Data(contentsOf: URL(fileURLWithPath: plistPath)),
              let updated = updateServicePlistAutostartData(plistData: data, enabled: enabled),
              updated != data else {
            return
        }
        try? writeAtomically(data: updated, toPath: plistPath)
    }

    static func markServiceStoppedInStatus(agentDir: String) {
        let statusPath = agentDir + "/indexing-service-status.json"
        guard let statusData = try? Data(contentsOf: URL(fileURLWithPath: statusPath)),
              var json = (try? JSONSerialization.jsonObject(with: statusData, options: [])) as? [String: Any] else {
            return
        }
        if (json["running"] as? Bool) == false { return }
        json["running"] = false
        json["updatedAt"] = ISO8601DateFormatter().string(from: Date())
        if let updatedData = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted]) {
            try? writeAtomically(data: updatedData, toPath: statusPath)
        }
    }

    static func syncOrRemoveTrayLaunchAgent(agentDir: String, home: String = NSHomeDirectory()) {
        if isTrayEnabled(agentDir: agentDir) {
            syncTrayLaunchAgentPlist(agentDir: agentDir, home: home)
        } else {
            removeTrayLaunchAgentPlists(agentDir: agentDir, home: home)
        }
    }

    static func disableTrayIcon(agentDir: String, home: String = NSHomeDirectory()) {
        updateJsonObjectFile(atPath: agentDir + "/code-rag.json", agentDir: agentDir) { json in
            json["enableTray"] = false
        }
        removeTrayLaunchAgentPlists(agentDir: agentDir, home: home)
    }

    static func isDefaultAgentDir(_ agentDir: String, home: String = NSHomeDirectory()) -> Bool {
        let resolvedAgentDir = URL(fileURLWithPath: agentDir).resolvingSymlinksInPath().standardizedFileURL.path
        let defaultAgentDir = URL(fileURLWithPath: home + "/.p/agent").resolvingSymlinksInPath().standardizedFileURL.path
        return resolvedAgentDir == defaultAgentDir
    }

    static func syncTrayLaunchAgentPlist(agentDir: String, home: String = NSHomeDirectory()) {
        guard isDefaultAgentDir(agentDir, home: home) else { return }
        let fm = FileManager.default
        let serviceDir = agentDir + "/indexing-service"
        let launchAgentsDir = home + "/Library/LaunchAgents"
        let canonicalAgentDir = URL(fileURLWithPath: agentDir).resolvingSymlinksInPath().standardizedFileURL.path
        let candidates = Set([
            trayLaunchdLabel(agentDir: agentDir) + ".plist",
            trayLaunchdLabel(agentDir: canonicalAgentDir) + ".plist",
        ])
        for name in candidates.sorted() {
            let srcPath = serviceDir + "/" + name
            guard isRegularNonSymlinkFile(srcPath),
                  let data = try? Data(contentsOf: URL(fileURLWithPath: srcPath)) else { continue }
            let dstPath = launchAgentsDir + "/" + name
            let existing = try? Data(contentsOf: URL(fileURLWithPath: dstPath))
            if existing != data {
                try? fm.createDirectory(atPath: launchAgentsDir, withIntermediateDirectories: true)
                try? writeAtomically(data: data, toPath: dstPath)
            }
            return
        }
    }

    static func removeTrayLaunchAgentPlists(agentDir: String, home: String = NSHomeDirectory()) {
        guard isDefaultAgentDir(agentDir, home: home) else { return }
        let launchAgentsDir = home + "/Library/LaunchAgents"
        if let entries = try? FileManager.default.contentsOfDirectory(atPath: launchAgentsDir) {
            for name in entries where name.hasPrefix(trayLaunchdLabelPrefix + ".") && name.hasSuffix(".plist") {
                try? FileManager.default.removeItem(atPath: launchAgentsDir + "/" + name)
            }
        }
    }

    private static func updateJsonObjectFile(
        atPath filePath: String,
        agentDir: String,
        mutate: (inout [String: Any]) -> Void
    ) {
        let fm = FileManager.default
        var json: [String: Any]
        if !fm.fileExists(atPath: filePath) {
            try? fm.createDirectory(
                atPath: agentDir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            json = [:]
        } else if let data = try? Data(contentsOf: URL(fileURLWithPath: filePath)),
                  let parsed = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any] {
            json = parsed
        } else {
            return
        }
        mutate(&json)
        if let updated = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted, .sortedKeys]) {
            try? writeAtomically(data: updated, toPath: filePath)
        }
    }

    private static func isRegularNonSymlinkFile(_ path: String) -> Bool {
        var info = stat()
        guard lstat(path, &info) == 0 else { return false }
        return (info.st_mode & S_IFMT) == S_IFREG
    }

    static func writeAtomically(data: Data, toPath path: String) throws {
        let tmpPath = "\(path).\(ProcessInfo.processInfo.processIdentifier).\(UUID().uuidString).tmp"
        let fd = open(tmpPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        if fd < 0 {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        var closed = false
        defer {
            if !closed { _ = close(fd) }
        }
        let writeError: Int32? = data.withUnsafeBytes { rawBuffer -> Int32? in
            guard let base = rawBuffer.baseAddress else { return nil }
            var offset = 0
            while offset < data.count {
                let written = Darwin.write(fd, base.advanced(by: offset), data.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    return errno
                }
                offset += written
            }
            return nil
        }
        if let err = writeError {
            _ = close(fd)
            closed = true
            _ = unlink(tmpPath)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(err))
        }
        if close(fd) != 0 {
            let err = errno
            closed = true
            _ = unlink(tmpPath)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(err))
        }
        closed = true
        if rename(tmpPath, path) != 0 {
            let err = errno
            _ = unlink(tmpPath)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(err))
        }
    }
}
