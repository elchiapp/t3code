import AppKit
import CryptoKit
import Foundation

private let files = FileManager.default
private let home = files.homeDirectoryForCurrentUser
private let channelRoot = home.appendingPathComponent(
  "Library/Mobile Documents/com~apple~CloudDocs/Codex-App-Delivery/t3-attested")
private let maintenance = home.appendingPathComponent(
  "Library/Application Support/T3 Attested Maintenance")
private let bundleName = "T3 Attested.app"
private let bundleId = "io.elchiapp.t3attested.desktop"
private let teamId = "MLH5T4W793"
private let versionPattern = #"^\d+\.\d+\.\d+-turing\.\d+$"#
private let statusFilename = "air-last-status.json"
private let backgroundMarker = maintenance.appendingPathComponent("air-background-checked")
private let updateJob = "net.marco.t3-attested-air-update"
private let oldOneShot = "net.marco.t3-attested-air-upgrade-0.1.11-turing.23"
private let userDomain = "gui/\(getuid())"

private struct UpdateError: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

private struct Channel: Decodable {
  let schema: Int
  let version: String
  let proCanary: String
  let manifest: String
}

private struct Manifest: Decodable {
  let schema: Int
  let version: String
  let zip: String
  let zipSha256: String
  let bundleId: String
  let teamId: String
  let stagingPassed: Bool
}

private func run(_ executable: String, _ arguments: [String]) throws -> String {
  let child = Process()
  let pipe = Pipe()
  child.executableURL = URL(fileURLWithPath: executable)
  child.arguments = arguments
  child.standardOutput = pipe
  child.standardError = pipe
  try child.run()
  let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
  child.waitUntilExit()
  let output = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  guard child.terminationStatus == 0 else {
    throw UpdateError("\(URL(fileURLWithPath: executable).lastPathComponent): \(output)")
  }
  return output
}

private func version(of bundle: URL) throws -> String {
  let info = try Data(contentsOf: bundle.appendingPathComponent("Contents/Info.plist"))
  let descriptor = try PropertyListSerialization.propertyList(from: info, format: nil)
  guard let values = descriptor as? [String: Any],
    values["CFBundleIdentifier"] as? String == bundleId,
    let release = values["CFBundleShortVersionString"] as? String,
    release.range(of: versionPattern, options: .regularExpression) != nil
  else { throw UpdateError("Invalid T3 Attested app bundle") }
  return release
}

private func serial(_ version: String) -> Int? {
  guard version.range(of: versionPattern, options: .regularExpression) != nil,
    let last = version.split(separator: ".").last
  else { return nil }
  return Int(last)
}

private func requestDownload(_ url: URL) {
  try? files.startDownloadingUbiquitousItem(at: url)
}

private func readChannel() throws -> Channel? {
  let channelURL = channelRoot.appendingPathComponent("channel.json")
  requestDownload(channelURL)
  guard files.fileExists(atPath: channelURL.path) else { return nil }
  let channel = try JSONDecoder().decode(Channel.self, from: Data(contentsOf: channelURL))
  guard serial(channel.version) != nil,
    channel.schema == 1, channel.manifest == "releases/\(channel.version)/manifest.json"
  else { throw UpdateError("Invalid T3 Attested update channel") }
  return channel
}

private func channelUpdate(for app: URL) throws -> Channel? {
  guard let channel = try readChannel(), let offered = serial(channel.version),
    let installed = try serial(version(of: app))
  else { return nil }
  guard channel.proCanary == "healthy", offered > installed,
    !files.fileExists(atPath: maintenance.appendingPathComponent("air-failed-\(channel.version)").path)
  else { return nil }
  return channel
}

private func availableFile(_ url: URL, deadline: Date) throws {
  repeat {
    requestDownload(url)
    if files.fileExists(atPath: url.path),
      (try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
        .ubiquitousItemDownloadingStatus) != .notDownloaded {
      return
    }
    Thread.sleep(forTimeInterval: 2)
  } while Date() < deadline
  throw UpdateError("iCloud has not downloaded \(url.lastPathComponent) yet")
}

private func digest(_ url: URL) throws -> String {
  let handle = try FileHandle(forReadingFrom: url)
  defer { try? handle.close() }
  var hash = SHA256()
  while let bytes = try handle.read(upToCount: 1_048_576), !bytes.isEmpty { hash.update(data: bytes) }
  return hash.finalize().map { String(format: "%02x", $0) }.joined()
}

private func makeDirectory(_ url: URL) throws {
  try files.createDirectory(at: url, withIntermediateDirectories: true,
    attributes: [.posixPermissions: 0o700])
}

private func verify(_ candidate: URL, release: String, current: URL) throws {
  guard try version(of: candidate) == release else {
    throw UpdateError("The signed app version does not match the update")
  }
  let requirements = try run("/usr/bin/codesign", ["-d", "-r-", current.path])
  guard let designated = requirements.components(separatedBy: "\n")
    .first(where: { $0.hasPrefix("designated => ") })
  else { throw UpdateError("The installed app has no designated signing requirement") }
  _ = try run("/usr/bin/codesign", [
    "--verify", "--deep", "--strict", "-R", "=" + designated.dropFirst("designated => ".count),
    candidate.path,
  ])
  let signature = try run("/usr/bin/codesign", ["-dv", candidate.path])
  guard signature.components(separatedBy: "\n").contains("TeamIdentifier=\(teamId)") else {
    throw UpdateError("The update has the wrong signing team")
  }
  guard !(try run("/usr/bin/xattr", ["-r", candidate.path])).contains("com.apple.quarantine") else {
    throw UpdateError("macOS quarantined the update")
  }
}

private func prepare(_ app: URL, release: String) throws -> URL {
  guard let channel = try channelUpdate(for: app), channel.version == release else {
    throw UpdateError("The available release changed. Check again before downloading.")
  }
  let manifestURL = channelRoot.appendingPathComponent(channel.manifest)
  let deadline = Date().addingTimeInterval(150)
  try availableFile(manifestURL, deadline: deadline)
  let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: manifestURL))
  guard manifest.schema == 1, manifest.version == release, manifest.stagingPassed,
    manifest.zip == "T3-Attested-\(release)-arm64.zip",
    manifest.zipSha256.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil,
    manifest.teamId == teamId, manifest.bundleId == bundleId
  else { throw UpdateError("Invalid T3 Attested release manifest") }
  let archive = manifestURL.deletingLastPathComponent().appendingPathComponent(manifest.zip)
  try availableFile(archive, deadline: deadline)
  let stage = maintenance.appendingPathComponent("air-work/\(release)-\(UUID().uuidString)")
  try makeDirectory(stage)
  do {
    let copy = stage.appendingPathComponent(manifest.zip)
    try files.copyItem(at: archive, to: copy)
    guard try digest(copy) == manifest.zipSha256 else {
      throw UpdateError("The update archive checksum does not match")
    }
    let extracted = stage.appendingPathComponent("app")
    try makeDirectory(extracted)
    _ = try run("/usr/bin/ditto", ["-x", "-k", copy.path, extracted.path])
    try files.removeItem(at: copy)
    let candidate = extracted.appendingPathComponent(bundleName)
    try verify(candidate, release: release, current: app)
    return candidate
  } catch {
    try? files.removeItem(at: stage)
    throw error
  }
}

private let busyQuery = """
  SELECT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
    WHERE status IN ('preparing','starting','running','waiting')
       OR (status='queued' AND json_extract(payload_json,'$.queueHeld') IS NOT 1));
  """

private func requireIdle(_ data: URL) throws {
  let db = data.appendingPathComponent("statev2.sqlite")
  let busy = try run("/usr/bin/sqlite3", ["-readonly", "-cmd", ".timeout 5000", db.path, busyQuery])
  guard busy == "0" else { throw UpdateError("Finish the active T3 turns before installing the update.") }
}

private func databaseFiles(_ data: URL) throws -> [URL] {
  try files.contentsOfDirectory(at: data, includingPropertiesForKeys: nil).filter {
    $0.lastPathComponent.range(of: #"\.sqlite(-wal|-shm)?$"#, options: .regularExpression) != nil
  }
}

private func snapshot(_ data: URL, into backup: URL) throws {
  try makeDirectory(backup)
  let originals = try databaseFiles(data)
  guard originals.contains(where: { $0.lastPathComponent == "statev2.sqlite" }) else {
    throw UpdateError("Could not locate the Air's T3 database")
  }
  for original in originals {
    try files.copyItem(at: original, to: backup.appendingPathComponent(original.lastPathComponent))
  }
  let copy = backup.appendingPathComponent("statev2.sqlite")
  guard try run("/usr/bin/sqlite3", [copy.path, "PRAGMA journal_mode=DELETE; PRAGMA quick_check;"])
      == "delete\nok"
  else {
    throw UpdateError("The T3 database backup did not pass its integrity check")
  }
  try requireIdle(backup)
}

private func restore(_ backup: URL, to data: URL) throws {
  let saved = try databaseFiles(backup)
  let recoveredDatabases = Set(saved.filter { $0.pathExtension == "sqlite" }.map(\.lastPathComponent))
  for live in try databaseFiles(data) {
    let name = live.lastPathComponent
    let base = name.hasSuffix("-wal") || name.hasSuffix("-shm") ? String(name.dropLast(4)) : name
    if recoveredDatabases.contains(base) { try files.removeItem(at: live) }
  }
  for file in saved {
    try files.copyItem(at: file, to: data.appendingPathComponent(file.lastPathComponent))
  }
}

private func exchange(_ app: URL, _ incoming: URL) throws {
  guard renameatx_np(AT_FDCWD, app.path, AT_FDCWD, incoming.path, UInt32(RENAME_SWAP)) == 0 else {
    throw UpdateError("Could not swap the T3 Attested app: \(String(cString: strerror(errno)))")
  }
}

private func api(_ address: String, _ path: String) -> [String: Any]? {
  guard let bytes = try? run("/usr/bin/curl", ["-fsS", "--max-time", "3", address + path]).data(using: .utf8)
  else { return nil }
  return (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any]
}

private let environmentPath = "/.well-known/t3/environment"

private func healthy(_ release: String, tailnet: String?) -> Bool {
  guard api("http://127.0.0.1:3773", environmentPath)?["serverVersion"] as? String == release,
    let phase = api("http://127.0.0.1:3420", "/status")?["phase"] as? String, !phase.isEmpty,
    !phase.contains("error"), !phase.contains("crash")
  else { return false }
  if let tailnet {
    return api("http://\(tailnet):3773", environmentPath)?["serverVersion"] as? String == release
  }
  return true
}

private func tailscaleAddress() -> String? {
  for path in ["/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"] {
    if files.isExecutableFile(atPath: path), let address = try? run(path, ["ip", "-4"]),
      address.range(of: #"^100\.\d+\.\d+\.\d+$"#, options: .regularExpression) != nil {
      return address
    }
  }
  return nil
}

private func appProcess(_ bundle: URL) -> NSRunningApplication? {
  NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first {
    $0.bundleURL?.standardizedFileURL.path == bundle.standardizedFileURL.path
  }
}

private func awaitCondition(seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
  let deadline = Date().addingTimeInterval(seconds)
  repeat {
    if condition() { return true }
    Thread.sleep(forTimeInterval: 1)
  } while Date() < deadline
  return false
}

private func writeStatus(_ state: String, release: String, installed: String, detail: String) {
  let status: [String: Any] = ["schema": 1, "version": release, "status": state,
    "installedVersion": installed, "detail": detail, "at": ISO8601DateFormatter().string(from: Date())]
  guard let bytes = try? JSONSerialization.data(withJSONObject: status) else { return }
  try? bytes.write(to: maintenance.appendingPathComponent(statusFilename), options: .atomic)
  let sync = channelRoot.appendingPathComponent("air-status")
  try? makeDirectory(sync)
  try? bytes.write(to: sync.appendingPathComponent("\(release).json"), options: .atomic)
}

private func install(_ app: URL, candidate: URL, data: URL, release: String,
  shutDown: () throws -> Void) throws {
  let installed = try version(of: app)
  guard try channelUpdate(for: app)?.version == release else {
    throw UpdateError("This release is no longer available to install")
  }
  try makeDirectory(maintenance)
  let lock = maintenance.appendingPathComponent("air-update.lock")
  try files.createDirectory(at: lock, withIntermediateDirectories: false)
  defer { try? files.removeItem(at: lock) }
  let tailnet = tailscaleAddress()
  let backup = maintenance.appendingPathComponent("air-backups/\(UUID().uuidString)-\(installed)")
  let incoming = app.deletingLastPathComponent()
    .appendingPathComponent(".T3 Attested Update \(UUID().uuidString).app")
  try verify(candidate, release: release, current: app)
  _ = try run("/usr/bin/ditto", [candidate.path, incoming.path])
  var retainIncoming = false
  defer { if !retainIncoming { try? files.removeItem(at: incoming) } }
  try verify(incoming, release: release, current: app)
  try shutDown()
  do {
    guard api("http://127.0.0.1:3773", environmentPath) == nil else {
      throw UpdateError("Another T3 process still owns the local server")
    }
    try snapshot(data, into: backup.appendingPathComponent("userdata"))
    _ = try run("/usr/bin/ditto", [app.path, backup.appendingPathComponent(bundleName).path])
    try exchange(app, incoming)
    retainIncoming = true
  } catch {
    _ = try? run("/usr/bin/open", ["-a", app.path])
    writeStatus("failed", release: release, installed: installed, detail: error.localizedDescription)
    throw error
  }
  _ = try? run("/usr/bin/open", ["-a", app.path])
  if awaitCondition(seconds: 240, { healthy(release, tailnet: tailnet) }) {
    retainIncoming = false
    try? files.removeItem(at: candidate.deletingLastPathComponent().deletingLastPathComponent())
    writeStatus("installed", release: release, installed: release, detail: "Healthy after install")
    return
  }
  _ = files.createFile(atPath: maintenance.appendingPathComponent("air-failed-\(release)").path,
    contents: Data())
  do {
    _ = appProcess(app)?.terminate()
    guard awaitCondition(seconds: 60, {
      appProcess(app) == nil && api("http://127.0.0.1:3773", environmentPath) == nil
    }) else { throw UpdateError("T3 still owns the local server during rollback") }
    try restore(backup.appendingPathComponent("userdata"), to: data)
    try exchange(app, incoming)
    retainIncoming = false
    _ = try run("/usr/bin/open", ["-a", app.path])
    let recovered = awaitCondition(seconds: 240, { healthy(installed, tailnet: tailnet) })
    writeStatus(recovered ? "rolled_back" : "rollback_unhealthy",
      release: release, installed: installed, detail: "The new release failed its health check")
  } catch {
    writeStatus("rollback_unhealthy", release: release, installed: (try? version(of: app)) ?? release,
      detail: error.localizedDescription)
    throw error
  }
}

private func backgroundUpdate(_ app: URL, data: URL) throws {
  guard let channel = try readChannel() else {
    throw UpdateError("The background updater could not read the iCloud channel")
  }
  try makeDirectory(maintenance)
  try Data(channel.version.utf8).write(to: backgroundMarker, options: .atomic)
  guard let release = try channelUpdate(for: app) else { return }
  let info = try run("/usr/sbin/ioreg", ["-c", "IOHIDSystem"])
  guard let idleLine = info.components(separatedBy: "\n").first(where: { $0.contains("\"HIDIdleTime\"") }),
    let idle = idleLine.split(separator: " ").last.flatMap({ UInt64($0) }),
    idle >= 1_200_000_000_000
  else { return }
  if appProcess(app) != nil {
    guard try healthy(version(of: app), tailnet: tailscaleAddress()) else { return }
    try requireIdle(data)
  }
  let candidate = try prepare(app, release: release.version)
  try install(app, candidate: candidate, data: data, release: release.version) {
    guard let running = appProcess(app) else { return }
    try requireIdle(data)
    guard running.terminate(), awaitCondition(seconds: 60, { appProcess(app) == nil }) else {
      throw UpdateError("T3 Attested did not quit for the idle update")
    }
  }
}

private func launchAgent(_ label: String) -> URL {
  home.appendingPathComponent("Library/LaunchAgents/\(label).plist")
}

private func archiveCompletedOneShot(in backups: URL) throws {
  let plist = launchAgent(oldOneShot)
  guard files.fileExists(atPath: plist.path) else { return }
  let status = try run("/bin/launchctl", ["print", "\(userDomain)/\(oldOneShot)"])
  guard status.contains("state = not running"), status.contains("last exit code = 0") else { return }
  _ = try run("/bin/launchctl", ["bootout", "\(userDomain)/\(oldOneShot)"])
  try files.moveItem(at: plist, to: backups.appendingPathComponent(plist.lastPathComponent))
}

private func adoptLegacyJob(_ app: URL, data: URL) throws {
  let expected = "/Applications/\(bundleName)"
  let plist = launchAgent(updateJob)
  guard app.standardizedFileURL.path == expected,
    files.fileExists(atPath: plist.path),
    let channel = try readChannel(), channel.proCanary == "healthy", try channel.version == version(of: app)
  else { return }
  let original = try Data(contentsOf: plist)
  let parsed = try PropertyListSerialization.propertyList(from: original, format: nil)
  guard var job = parsed as? [String: Any], job["Label"] as? String == updateJob,
    let arguments = job["ProgramArguments"] as? [String],
    arguments.last == home.appendingPathComponent(".local/libexec/t3-attested/t3a-air-update.sh").path,
    try healthy(version(of: app), tailnet: tailscaleAddress()),
    let service = try? run("/bin/launchctl", ["print", "\(userDomain)/\(updateJob)"]),
    service.contains("state = not running")
  else { return }
  try makeDirectory(maintenance)
  let lock = maintenance.appendingPathComponent("air-update.lock")
  try files.createDirectory(at: lock, withIntermediateDirectories: false)
  defer { try? files.removeItem(at: lock) }
  let archive = maintenance.appendingPathComponent("retired-launch-agents")
  try makeDirectory(archive)
  try original.write(to: archive.appendingPathComponent(plist.lastPathComponent), options: .atomic)
  job["ProgramArguments"] = [app.appendingPathComponent("Contents/Helpers/T3 Attested Updates").path,
    "background", app.path, data.path]
  job["AssociatedBundleIdentifiers"] = [bundleId]
  job["RunAtLoad"] = false
  let migrated = try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
  _ = try run("/bin/launchctl", ["bootout", "\(userDomain)/\(updateJob)"])
  do {
    try migrated.write(to: plist, options: .atomic)
    _ = try run("/bin/launchctl", ["bootstrap", userDomain, plist.path])
    try? files.removeItem(at: backgroundMarker)
    _ = try run("/bin/launchctl", ["kickstart", "\(userDomain)/\(updateJob)"])
    guard awaitCondition(seconds: 15, {
      (try? String(contentsOf: backgroundMarker, encoding: .utf8)) == channel.version
    }) else { throw UpdateError("The bundled background updater could not read the release channel") }
  } catch {
    _ = try? run("/bin/launchctl", ["bootout", "\(userDomain)/\(updateJob)"])
    try original.write(to: plist, options: .atomic)
    _ = try run("/bin/launchctl", ["bootstrap", userDomain, plist.path])
    throw error
  }
  try? archiveCompletedOneShot(in: archive)
  let status = channelRoot.appendingPathComponent("air-status/updater.json")
  let report = try JSONSerialization.data(withJSONObject: [
    "schema": 1, "version": channel.version, "name": "T3 Attested Updates",
    "status": "bundled", "at": ISO8601DateFormatter().string(from: Date()),
  ])
  try? report.write(to: status, options: .atomic)
}

do {
  let arguments = CommandLine.arguments
  guard arguments.count >= 3 else { throw UpdateError("Missing update command or app path") }
  let app = URL(fileURLWithPath: arguments[2], isDirectory: true)
  switch (arguments[1], arguments.count) {
  case ("check", 3), ("check", 4):
    if arguments.count == 4 {
      try? adoptLegacyJob(app, data: URL(fileURLWithPath: arguments[3], isDirectory: true))
    }
    if let release = try channelUpdate(for: app) { print(release.version) }
  case ("background", 4):
    try backgroundUpdate(app, data: URL(fileURLWithPath: arguments[3], isDirectory: true))
  case ("prepare", 4):
    print(try prepare(app, release: arguments[3]).path)
  case ("idle", 4):
    guard try healthy(version(of: app), tailnet: tailscaleAddress()) else {
      throw UpdateError("The Air's T3 server or verifier is not healthy enough to update.")
    }
    try requireIdle(URL(fileURLWithPath: arguments[3], isDirectory: true))
  case ("install", 7):
    guard let parent = pid_t(arguments[6]), parent > 1 else { throw UpdateError("Invalid T3 process") }
    let candidate = URL(fileURLWithPath: arguments[3], isDirectory: true)
    let work = maintenance.appendingPathComponent("air-work").standardizedFileURL.path + "/"
    guard candidate.standardizedFileURL.path.hasPrefix(work), candidate.lastPathComponent == bundleName
    else { throw UpdateError("Invalid staged app path") }
    try install(app, candidate: candidate, data: URL(fileURLWithPath: arguments[4], isDirectory: true),
      release: arguments[5]) {
      print("ready")
      fflush(stdout)
      guard awaitCondition(seconds: 60, { kill(parent, 0) != 0 && errno == ESRCH }) else {
        throw UpdateError("T3 Attested did not exit, so the update was cancelled")
      }
    }
  default:
    throw UpdateError("Invalid update command")
  }
} catch {
  FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
  exit(1)
}
