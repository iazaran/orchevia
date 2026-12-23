// Reads and presses what Orchevia shows on a Mac, through the Accessibility
// interface that VoiceOver uses: WKWebView has no debugging port in a release.
//
//   mac <process id>
//
// One command per line, one JSON answer per line:
//   look | press <name> | menu <start of a name>
import ApplicationServices
import Foundation

guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]) else {
  FileHandle.standardError.write("usage: mac <process id>\n".data(using: .utf8)!)
  exit(2)
}
let app = AXUIElementCreateApplication(pid)
_ = AXUIElementSetMessagingTimeout(app, 10)

func value(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var found: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &found) == .success else {
    return nil
  }
  return found
}
func text(_ element: AXUIElement, _ name: String) -> String {
  return (value(element, name) as? String) ?? ""
}
func children(_ element: AXUIElement, _ name: String = "AXChildren") -> [AXUIElement] {
  return (value(element, name) as? [AXUIElement]) ?? []
}
func plain(_ text: String) -> String {
  return text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

let pressable: Set<String> = [
  "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuButton", "AXPopUpButton",
  "AXDisclosureTriangle",
]
struct Control {
  let element: AXUIElement
  let name: String
  let enabled: Bool
}
struct Seen {
  var words: [String] = []
  var controls: [Control] = []
  var web = false
}

func read(_ element: AXUIElement, _ seen: inout Seen, _ depth: Int) {
  if depth > 80 { return }
  let role = text(element, "AXRole")
  if role == "AXWebArea" { seen.web = true }
  if role == "AXStaticText" { seen.words.append(text(element, "AXValue")) }
  let before = seen.words.count
  for child in children(element) { read(child, &seen, depth + 1) }
  if pressable.contains(role) {
    // The given label first, then the title, then the words inside.
    let names = [
      text(element, "AXDescription"), text(element, "AXTitle"),
      seen.words[before...].joined(separator: " "),
    ]
    let name = plain(names.first(where: { !plain($0).isEmpty }) ?? "")
    let enabled = (value(element, "AXEnabled") as? Bool) ?? true
    seen.controls.append(Control(element: element, name: name, enabled: enabled))
    // A label on a button can hide its words, such as "Inbox, 2 unread".
    if seen.words.count == before { seen.words.append(name) }
  }
}
func look() -> Seen {
  var seen = Seen()
  for window in children(app, "AXWindows") { read(window, &seen, 0) }
  return seen
}

func menuItem(_ start: String) -> AXUIElement? {
  guard let bar = value(app, "AXMenuBar") else { return nil }
  for title in children(bar as! AXUIElement) {
    for menu in children(title) {
      for item in children(menu) where text(item, "AXTitle").hasPrefix(start) { return item }
    }
  }
  return nil
}
func press(_ element: AXUIElement) -> Bool {
  return AXUIElementPerformAction(element, "AXPress" as CFString) == .success
}

func answer(_ object: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: object)
  print(String(data: data, encoding: .utf8)!)
  fflush(stdout)
}

while let line = readLine() {
  let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
  let name = parts.count > 1 ? parts[1] : ""
  switch parts.first ?? "" {
  case "look":
    let seen = look()
    answer([
      "trusted": AXIsProcessTrusted(),
      "web": seen.web,
      "text": plain(seen.words.joined(separator: " ")),
      "controls": seen.controls.map { ["name": $0.name, "enabled": $0.enabled] as [String: Any] },
    ])
  case "press":
    let wanted = name.filter { !$0.isWhitespace }
    let found = look().controls.first { control in
      let own = control.name.filter { !$0.isWhitespace }
      return control.enabled && (own == wanted || own.hasPrefix(wanted + ","))
    }
    answer(["done": found.map { press($0.element) } ?? false])
  case "menu":
    answer(["done": menuItem(name).map(press) ?? false])
  default:
    answer(["error": "Unknown command"])
  }
}
