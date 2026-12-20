import CryptoKit
import Foundation
import LocalAuthentication
import Security

// Shared by the iOS module and the Mac's existing T3 authentication helper.
// Only the Secure Enclave's device-bound, wrapped representation is persisted.
enum T3ApprovalKey {
  enum Failure: Error { case unavailable, invalid, missing }

  private static func key(
    _ create: Bool,
    context: LAContext? = nil
  ) throws -> SecureEnclave.P256.Signing.PrivateKey {
    guard SecureEnclave.isAvailable else { throw Failure.unavailable }
    let base = try FileManager.default.url(
      for: .applicationSupportDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: create
    )
    var dir = base.appendingPathComponent("T3 Attested/DeviceApprovals", isDirectory: true)
    let file = dir.appendingPathComponent("signing-key.enclave")
    if FileManager.default.fileExists(atPath: file.path) {
      let attrs = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
      guard attrs.isRegularFile == true, attrs.isSymbolicLink != true, (attrs.fileSize ?? 0) <= 8192
      else { throw Failure.invalid }
      return try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: Data(contentsOf: file),
        authenticationContext: context
      )
    }
    guard create else { throw Failure.missing }
    try FileManager.default.createDirectory(
      at: dir,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700]
    )
    var options = URLResourceValues()
    options.isExcludedFromBackup = true
    try dir.setResourceValues(options)
    // Allow biometric or device-credential authentication (Touch ID / Mac password on macOS,
    // Face ID / passcode on iOS) so paired approvals also work over remote desktop sessions.
    let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .userPresence]
    guard
      let acl = SecAccessControlCreateWithFlags(
        nil,
        kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        flags,
        nil
      )
    else { throw Failure.unavailable }
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: acl)
    try key.dataRepresentation.write(to: file, options: .withoutOverwriting)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    return key
  }

  static func publicKey(create: Bool) throws -> String {
    try key(create).publicKey.x963Representation.base64EncodedString()
  }

  static func sign(_ text: String, reason: String) throws -> String {
    guard
      text.hasPrefix("[\"T3 paired approvals v2\","),
      text.utf8.count <= 4096,
      !reason.isEmpty,
      reason.count <= 512
    else { throw Failure.invalid }
    let context = LAContext()
    context.localizedReason = reason
    context.touchIDAuthenticationAllowableReuseDuration = 0
    defer { context.invalidate() }
    let signingKey = try key(false, context: context)
    return try signingKey.signature(for: Data(text.utf8)).derRepresentation.base64EncodedString()
  }

  static func verify(_ peer: String, _ text: String, _ signature: String) -> Bool {
    guard
      let pub = Data(base64Encoded: peer),
      let bytes = Data(base64Encoded: signature),
      let key = try? P256.Signing.PublicKey(x963Representation: pub),
      let sig = try? P256.Signing.ECDSASignature(derRepresentation: bytes)
    else { return false }
    return key.isValidSignature(sig, for: Data(text.utf8))
  }
}
