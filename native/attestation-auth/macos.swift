import Foundation
import LocalAuthentication

@main
struct T3Authentication {
  static func main() async {
    guard CommandLine.arguments.count == 2 else { exit(3) }
    let reason = CommandLine.arguments[1]
    if reason == "--paired-device" {
      umask(0o077)
      do {
        let data = try FileHandle.standardInput.read(upToCount: 8193) ?? Data()
        guard data.count <= 8192 else {exit(3)}
        let request = try JSONDecoder().decode([String:String].self,from:data)
        switch request["action"] {
        case "create","public":
          print(try T3ApprovalKey.publicKey(create:request["action"]=="create"))
        case "sign":
          print(try T3ApprovalKey.sign(request["body"] ?? "", reason:request["reason"] ?? ""))
        default: exit(3)
        }
      } catch {exit(3)}
      return
    }
    guard !reason.isEmpty && reason.count <= 512 else { exit(3) }
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {exit(3)}
    do {
      let ok=try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason:reason)
      exit(ok ? 0 : 2)
    } catch {exit(2)}
  }
}
