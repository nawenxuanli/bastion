// Asks for Touch ID or the Mac's login password (the system's own prompt), for Bastion's saved passwords and cards.
// Usage: bastion-auth "<reason>" [timeout seconds]. Prints ok, no, or none (the Mac has nothing to ask for).
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let reason = args.count > 1 ? args[1] : "unlock your saved passwords"
let timeout = args.count > 2 ? (Double(args[2]) ?? 120) : 120
let context = LAContext()
var error: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { print("none"); exit(0) }
let done = DispatchSemaphore(value: 0)
var result = "no"
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
  result = ok ? "ok" : "no"
  done.signal()
}
if done.wait(timeout: .now() + timeout) == .timedOut { context.invalidate(); done.wait() }
print(result)
