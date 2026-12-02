import Foundation

// launchctl access. Every call here can block (process spawn, wait for exit), so callers
// must run it on a background queue, never from menuWillOpen or the main thread.

struct LaunchctlResult {
    /// nil when launchctl could not be spawned or had to be killed after the timeout.
    let exitCode: Int32?
    let stderr: String
    let timedOut: Bool
}

struct ServiceActionResult {
    let ok: Bool
    let message: String
}

struct ServiceSnapshot {
    let state: ServiceState
    let plistInstalled: Bool
    let probedAt: Date
}

enum ServiceControl {
    static let launchctlPath = "/bin/launchctl"
    static let probeTimeout: TimeInterval = 2
    static let stopTimeout: TimeInterval = 30
    static let startTimeout: TimeInterval = 10
    static let removalPollTimeout: TimeInterval = 10

    static func run(_ arguments: [String], timeout: TimeInterval) -> LaunchctlResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: launchctlPath)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        let errorPipe = Pipe()
        process.standardError = errorPipe
        let exited = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in exited.signal() }
        do {
            try process.run()
        } catch {
            return LaunchctlResult(exitCode: nil, stderr: "", timedOut: false)
        }
        if exited.wait(timeout: .now() + timeout) == .timedOut {
            process.terminate()
            if exited.wait(timeout: .now() + 0.5) == .timedOut {
                // SIGTERM may be ignored (inherited from stop()); SIGKILL cannot be.
                kill(process.processIdentifier, SIGKILL)
                _ = exited.wait(timeout: .now() + 1)
            }
            return LaunchctlResult(exitCode: nil, stderr: "", timedOut: true)
        }
        let data = errorPipe.fileHandleForReading.readDataToEndOfFile()
        return LaunchctlResult(
            exitCode: process.terminationStatus, stderr: String(decoding: data, as: UTF8.self), timedOut: false)
    }

    static func probe(uid: UInt32) -> ServiceState {
        let result = run(launchctlPrintArguments(uid: uid), timeout: probeTimeout)
        return serviceState(fromProbeExitCode: result.exitCode)
    }

    static func loadSnapshot(uid: UInt32, plistPath: String) -> ServiceSnapshot {
        return ServiceSnapshot(
            state: probe(uid: uid),
            plistInstalled: FileManager.default.fileExists(atPath: plistPath),
            probedAt: Date())
    }

    static func perform(
        _ operation: ServiceOperation,
        uid: UInt32,
        plistPath: String,
        agentDir: String? = nil
    ) -> ServiceActionResult {
        switch operation {
        case .stop:
            let priorServiceEnabled = agentDir.flatMap { ServicePersistence.readServiceEnabled(agentDir: $0) }
            if let dir = agentDir {
                // Persist before bootout so the daemon's do_stop preserves the tray cleanly.
                ServicePersistence.setServiceEnabled(false, agentDir: dir)
            }
            let arguments = launchctlArguments(for: .stop, uid: uid, plistPath: plistPath)
            let result = stopKeepingTrayAlive(arguments, timeout: stopTimeout, uid: uid)
            if result.exitCode == 0 || probe(uid: uid) == .notLoaded {
                let disableResult = run(launchctlDisableArguments(uid: uid), timeout: startTimeout)
                ServicePersistence.updatePlistAutostart(enabled: false, plistPath: plistPath)
                if let dir = agentDir {
                    ServicePersistence.markServiceStoppedInStatus(agentDir: dir)
                    ServicePersistence.syncOrRemoveTrayLaunchAgent(agentDir: dir)
                }
                if disableResult.exitCode == 0 {
                    return ServiceActionResult(ok: true, message: "")
                }
                let message = serviceFailureMessage(
                    operation: .stop, exitCode: disableResult.exitCode,
                    stderr: disableResult.stderr, timedOut: disableResult.timedOut)
                return ServiceActionResult(ok: false, message: message)
            }
            if let dir = agentDir {
                ServicePersistence.setServiceEnabled(priorServiceEnabled, agentDir: dir)
            }
            let message = serviceFailureMessage(
                operation: operation, exitCode: result.exitCode, stderr: result.stderr, timedOut: result.timedOut)
            return ServiceActionResult(ok: false, message: message)

        case .start:
            let priorServiceEnabled = agentDir.flatMap { ServicePersistence.readServiceEnabled(agentDir: $0) }
            ServicePersistence.updatePlistAutostart(enabled: true, plistPath: plistPath)
            if let dir = agentDir {
                ServicePersistence.setServiceEnabled(true, agentDir: dir)
                ServicePersistence.syncOrRemoveTrayLaunchAgent(agentDir: dir)
            }
            _ = run(launchctlEnableArguments(uid: uid), timeout: startTimeout)
            if probe(uid: uid) == .loaded {
                // Drop any stale in-memory job definition (e.g. KeepAlive=false) before bootstrapping.
                let bootoutArgs = launchctlArguments(for: .stop, uid: uid, plistPath: plistPath)
                _ = stopKeepingTrayAlive(bootoutArgs, timeout: stopTimeout, uid: uid)
            }
            let arguments = launchctlArguments(for: .start, uid: uid, plistPath: plistPath)
            let result = run(arguments, timeout: startTimeout)
            if result.exitCode == 0 {
                return ServiceActionResult(ok: true, message: "")
            }
            if probe(uid: uid) == .notLoaded, priorServiceEnabled == false {
                ServicePersistence.updatePlistAutostart(enabled: false, plistPath: plistPath)
                if let dir = agentDir { ServicePersistence.setServiceEnabled(false, agentDir: dir) }
                _ = run(launchctlDisableArguments(uid: uid), timeout: startTimeout)
            }
            let message = serviceFailureMessage(
                operation: operation, exitCode: result.exitCode, stderr: result.stderr, timedOut: result.timedOut)
            return ServiceActionResult(ok: false, message: message)

        case .restart:
            ServicePersistence.updatePlistAutostart(enabled: true, plistPath: plistPath)
            if let dir = agentDir {
                ServicePersistence.setServiceEnabled(true, agentDir: dir)
                ServicePersistence.syncOrRemoveTrayLaunchAgent(agentDir: dir)
            }
            let arguments = launchctlArguments(for: .restart, uid: uid, plistPath: plistPath)
            let result = run(arguments, timeout: startTimeout)
            if result.exitCode == 0 { return ServiceActionResult(ok: true, message: "") }
            let message = serviceFailureMessage(
                operation: operation, exitCode: result.exitCode, stderr: result.stderr, timedOut: result.timedOut)
            return ServiceActionResult(ok: false, message: message)
        }
    }

    /// The daemon owns this tray process and sends it SIGTERM while shutting down. Ignore
    /// SIGTERM for the duration of the bootout so the tray survives to offer "Start".
    private static func stopKeepingTrayAlive(_ arguments: [String], timeout: TimeInterval, uid: UInt32) -> LaunchctlResult {
        signal(SIGTERM, SIG_IGN)
        defer { signal(SIGTERM, SIG_DFL) }
        let result = run(arguments, timeout: timeout)
        if result.exitCode == 0 { waitForRemoval(uid: uid) }
        return result
    }

    /// bootout can return before launchd has dropped the job; a following bootstrap would race it.
    private static func waitForRemoval(uid: UInt32) {
        let deadline = Date().addingTimeInterval(removalPollTimeout)
        while Date() < deadline {
            if probe(uid: uid) != .loaded { return }
            Thread.sleep(forTimeInterval: 0.2)
        }
    }
}
