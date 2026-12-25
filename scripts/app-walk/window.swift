// Whether a program shows a window. The title of a window needs the right to record
// the screen, so this only looks for one with the size of an app window.
//
//   window <process id>
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]) else {
  FileHandle.standardError.write("usage: window <process id>\n".data(using: .utf8)!)
  exit(2)
}
let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
let shown = windows.contains { window in
  let number = { (key: CFString) in (window[key as String] as? NSNumber)?.int32Value }
  let bounds = window[kCGWindowBounds as String] as? [String: NSNumber] ?? [:]
  return number(kCGWindowOwnerPID) == pid && number(kCGWindowLayer) == 0
    && (bounds["Width"]?.doubleValue ?? 0) >= 300 && (bounds["Height"]?.doubleValue ?? 0) >= 200
}
exit(shown ? 0 : 1)
