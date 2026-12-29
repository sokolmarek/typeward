// Reads the windows and the menu bar of a program over the accessibility
// interface of macOS, the same one that VoiceOver uses. There is no WebDriver
// for WKWebView, and AppleScript takes a minute for one page of the app.
//
//   macos-ui tree <pid>        every element with its name and place, as JSON
//   macos-ui menu <pid>        the menus with their items and shortcuts, as JSON
//   macos-ui click <x> <y>     a click with the mouse
//   macos-ui pdf <file>        the text of a PDF

import ApplicationServices
import Foundation
import PDFKit

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func text(_ element: AXUIElement, _ name: String) -> String {
  if let value = attribute(element, name) as? String { return value }
  if let value = attribute(element, name) as? NSNumber { return value.stringValue }
  return ""
}

func children(_ element: AXUIElement) -> [AXUIElement] {
  attribute(element, "AXChildren") as? [AXUIElement] ?? []
}

func frame(_ element: AXUIElement) -> CGRect {
  var point = CGPoint.zero
  var size = CGSize.zero
  if let value = attribute(element, "AXPosition") { AXValueGetValue(value as! AXValue, .cgPoint, &point) }
  if let value = attribute(element, "AXSize") { AXValueGetValue(value as! AXValue, .cgSize, &size) }
  return CGRect(origin: point, size: size)
}

func show(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value)
  print(String(data: data, encoding: .utf8)!)
}

func tree(_ root: AXUIElement) -> [[String: Any]] {
  var found: [[String: Any]] = []
  func walk(_ element: AXUIElement, _ depth: Int) {
    if depth > 60 || found.count > 4000 { return }
    let box = frame(element)
    found.append([
      "role": text(element, "AXRole"),
      "name": [text(element, "AXTitle"), text(element, "AXDescription")].first { !$0.isEmpty } ?? "",
      "value": String(text(element, "AXValue").prefix(4000)),
      "x": Int(box.minX), "y": Int(box.minY), "w": Int(box.width), "h": Int(box.height),
      "depth": depth,
    ])
    for child in children(element) { walk(child, depth + 1) }
  }
  for window in attribute(root, "AXWindows") as? [AXUIElement] ?? [] { walk(window, 0) }
  return found
}

func menu(_ root: AXUIElement) -> [[String: Any]] {
  guard let bar = attribute(root, "AXMenuBar") else { return [] }
  return children(bar as! AXUIElement).map { title in
    let items = children(title).flatMap(children).map { item in
      [
        "name": text(item, "AXTitle"),
        "key": text(item, "AXMenuItemCmdChar"),
        "modifiers": text(item, "AXMenuItemCmdModifiers"),
      ]
    }
    return ["name": text(title, "AXTitle"), "items": items]
  }
}

let arguments = CommandLine.arguments
switch arguments.count > 2 ? arguments[1] : "" {
case "tree", "menu":
  guard AXIsProcessTrusted() else {
    FileHandle.standardError.write("no permission to use the accessibility interface\n".data(using: .utf8)!)
    exit(3)
  }
  let app = AXUIElementCreateApplication(pid_t(arguments[2])!)
  show(arguments[1] == "tree" ? tree(app) : menu(app))
case "click":
  let at = CGPoint(x: Double(arguments[2])!, y: Double(arguments[3])!)
  for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(60_000)
  }
case "pdf":
  print(PDFDocument(url: URL(fileURLWithPath: arguments[2]))?.string ?? "")
default:
  FileHandle.standardError.write("usage: macos-ui tree|menu <pid>, click <x> <y>, or pdf <file>\n".data(using: .utf8)!)
  exit(2)
}
