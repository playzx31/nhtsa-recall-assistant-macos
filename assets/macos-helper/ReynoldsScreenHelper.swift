import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct WindowRecord {
    let handle: CGWindowID
    let title: String
    let owner: String
    let ownerPID: pid_t
    let bounds: CGRect
    let dpi: Int

    var json: [String: Any] {
        [
            "Handle": Int(handle), "Title": title, "Owner": owner,
            "X": Int(bounds.origin.x.rounded()), "Y": Int(bounds.origin.y.rounded()),
            "Width": Int(bounds.width.rounded()), "Height": Int(bounds.height.rounded()),
            "Dpi": dpi,
        ]
    }
}

enum HelperError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self { case .message(let message): return message }
    }
}

func number(_ request: [String: Any], _ key: String) throws -> Double {
    guard let value = request[key] as? NSNumber else { throw HelperError.message("Missing numeric value: \(key)") }
    return value.doubleValue
}

func string(_ request: [String: Any], _ key: String) throws -> String {
    guard let value = request[key] as? String else { throw HelperError.message("Missing text value: \(key)") }
    return value
}

func axValue(_ element: AXUIElement, _ attribute: CFString) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else { return nil }
    return value
}

func axString(_ element: AXUIElement, _ attribute: CFString) -> String {
    axValue(element, attribute) as? String ?? ""
}

func axBool(_ element: AXUIElement, _ attribute: CFString, fallback: Bool = false) -> Bool {
    (axValue(element, attribute) as? NSNumber)?.boolValue ?? fallback
}

func axPoint(_ element: AXUIElement, _ attribute: CFString) -> CGPoint? {
    guard let raw = axValue(element, attribute), CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    guard AXValueGetValue(raw as! AXValue, .cgPoint, &point) else { return nil }
    return point
}

func axSize(_ element: AXUIElement, _ attribute: CFString) -> CGSize? {
    guard let raw = axValue(element, attribute), CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    guard AXValueGetValue(raw as! AXValue, .cgSize, &size) else { return nil }
    return size
}

func axFrame(_ element: AXUIElement) -> CGRect? {
    guard let point = axPoint(element, kAXPositionAttribute as CFString), let size = axSize(element, kAXSizeAttribute as CFString) else { return nil }
    return CGRect(origin: point, size: size)
}

func matchingAXWindow(pid: pid_t, bounds: CGRect, title: String = "") -> AXUIElement? {
    let application = AXUIElementCreateApplication(pid)
    guard let values = axValue(application, kAXWindowsAttribute as CFString) as? [AXUIElement] else { return nil }
    return values.min { left, right in
        func score(_ element: AXUIElement) -> CGFloat {
            guard let frame = axFrame(element) else { return .greatestFiniteMagnitude }
            let geometry = abs(frame.origin.x - bounds.origin.x) + abs(frame.origin.y - bounds.origin.y)
                + abs(frame.width - bounds.width) + abs(frame.height - bounds.height)
            let titlePenalty: CGFloat = !title.isEmpty && axString(element, kAXTitleAttribute as CFString) != title ? 500 : 0
            return geometry + titlePenalty
        }
        return score(left) < score(right)
    }
}

func scaleForWindow(_ bounds: CGRect) -> CGFloat {
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    return NSScreen.screens.first(where: { NSPointInRect(center, $0.frame) })?.backingScaleFactor
        ?? NSScreen.main?.backingScaleFactor
        ?? 1
}

func visibleWindows() -> [WindowRecord] {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return [] }
    return raw.compactMap { item in
        guard (item[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let handleNumber = item[kCGWindowNumber as String] as? NSNumber,
              let ownerPID = (item[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
              let boundsDictionary = item[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: boundsDictionary),
              bounds.width >= 240, bounds.height >= 120 else { return nil }
        let handle = CGWindowID(handleNumber.uint32Value)
        let owner = item[kCGWindowOwnerName as String] as? String ?? ""
        var title = item[kCGWindowName as String] as? String ?? ""
        if title.isEmpty, let element = matchingAXWindow(pid: ownerPID, bounds: bounds) {
            title = axString(element, kAXTitleAttribute as CFString)
        }
        if title.isEmpty { title = owner }
        return WindowRecord(
            handle: handle,
            title: title,
            owner: owner,
            ownerPID: ownerPID,
            bounds: bounds,
            dpi: Int((72 * scaleForWindow(bounds)).rounded())
        )
    }
}

func window(_ handle: CGWindowID) -> WindowRecord? {
    visibleWindows().first(where: { $0.handle == handle })
}

func activeWindowHandle() -> CGWindowID {
    guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return 0 }
    let application = AXUIElementCreateApplication(pid)
    if let focusedRaw = axValue(application, kAXFocusedWindowAttribute as CFString),
       CFGetTypeID(focusedRaw) == AXUIElementGetTypeID() {
        let focused = unsafeBitCast(focusedRaw, to: AXUIElement.self)
        guard let focusedFrame = axFrame(focused) else { return visibleWindows().first(where: { $0.ownerPID == pid })?.handle ?? 0 }
        let title = axString(focused, kAXTitleAttribute as CFString)
        if let exact = visibleWindows().first(where: {
            $0.ownerPID == pid && abs($0.bounds.origin.x - focusedFrame.origin.x) < 4
                && abs($0.bounds.origin.y - focusedFrame.origin.y) < 4
                && abs($0.bounds.width - focusedFrame.width) < 4
                && abs($0.bounds.height - focusedFrame.height) < 4
                && (title.isEmpty || $0.title == title)
        }) { return exact.handle }
    }
    return visibleWindows().first(where: { $0.ownerPID == pid })?.handle ?? 0
}

func raiseWindow(_ record: WindowRecord) -> Bool {
    guard let application = NSRunningApplication(processIdentifier: record.ownerPID) else { return false }
    if let target = matchingAXWindow(pid: record.ownerPID, bounds: record.bounds, title: record.title) {
        let appElement = AXUIElementCreateApplication(record.ownerPID)
        AXUIElementSetAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, target)
        AXUIElementPerformAction(target, kAXRaiseAction as CFString)
    }
    application.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
    usleep(160_000)
    return activeWindowHandle() == record.handle
}

func normalizedPNG(x: Int, y: Int, width: Int, height: Int) throws -> String {
    guard width > 0, height > 0, width <= 20_000, height <= 20_000 else { throw HelperError.message("Invalid capture bounds.") }
    let rect = CGRect(x: x, y: y, width: width, height: height)
    guard let image = CGWindowListCreateImage(rect, .optionOnScreenOnly, kCGNullWindowID, [.bestResolution, .boundsIgnoreFraming]) else {
        throw HelperError.message("macOS could not capture the requested Reynolds region. Verify Screen Recording permission.")
    }
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
        throw HelperError.message("macOS could not create the local capture buffer.")
    }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let normalized = context.makeImage() else { throw HelperError.message("macOS could not normalize the local capture.") }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
        throw HelperError.message("macOS could not encode the local capture.")
    }
    CGImageDestinationAddImage(destination, normalized, nil)
    guard CGImageDestinationFinalize(destination) else { throw HelperError.message("macOS could not finish the local capture.") }
    return (data as Data).base64EncodedString()
}

func genericControlType(_ role: String) -> String {
    switch role {
    case kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole: return "ControlType.Edit"
    case kAXButtonRole: return "ControlType.Button"
    case kAXTableRole, kAXOutlineRole: return "ControlType.Table"
    default: return role
    }
}

func automationElements(for record: WindowRecord) -> [[String: Any]] {
    guard let root = matchingAXWindow(pid: record.ownerPID, bounds: record.bounds, title: record.title) else { return [] }
    var result: [[String: Any]] = []
    var visited = Set<CFHashCode>()

    func visit(_ element: AXUIElement, depth: Int) {
        guard depth <= 14, result.count < 6_000 else { return }
        let identity = CFHash(element)
        guard !visited.contains(identity) else { return }
        visited.insert(identity)
        if let frame = axFrame(element), frame.width > 0, frame.height > 0 {
            let role = axString(element, kAXRoleAttribute as CFString)
            let title = axString(element, kAXTitleAttribute as CFString)
            let description = axString(element, kAXDescriptionAttribute as CFString)
            let placeholder = axString(element, kAXPlaceholderValueAttribute as CFString)
            result.append([
                "name": [title, description, placeholder].first(where: { !$0.isEmpty }) ?? "",
                "automationId": axString(element, kAXIdentifierAttribute as CFString),
                "controlType": genericControlType(role),
                "className": [role, axString(element, kAXSubroleAttribute as CFString)].filter { !$0.isEmpty }.joined(separator: "."),
                "enabled": axBool(element, kAXEnabledAttribute as CFString, fallback: true),
                "keyboardFocusable": role == kAXTextFieldRole || role == kAXTextAreaRole || role == kAXComboBoxRole,
                "x": Int(frame.origin.x.rounded()), "y": Int(frame.origin.y.rounded()),
                "width": Int(frame.width.rounded()), "height": Int(frame.height.rounded()),
            ])
        }
        if let children = axValue(element, kAXChildrenAttribute as CFString) as? [AXUIElement] {
            for child in children { visit(child, depth: depth + 1) }
        }
    }
    visit(root, depth: 0)
    return result
}

func accessibleValueAt(x: CGFloat, y: CGFloat) -> [String: Any] {
    let system = AXUIElementCreateSystemWide()
    var element: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(x), Float(y), &element) == .success, let element else {
        return ["supported": false, "value": NSNull()]
    }
    let value = axValue(element, kAXValueAttribute as CFString)
    if let text = value as? String { return ["supported": true, "value": text] }
    if let text = value as? NSAttributedString { return ["supported": true, "value": text.string] }
    return ["supported": false, "value": NSNull()]
}

func postKey(_ keyCode: CGKeyCode, flags: CGEventFlags = []) throws {
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) else {
        throw HelperError.message("macOS could not create the requested keyboard event.")
    }
    down.flags = flags
    up.flags = flags
    down.post(tap: .cghidEventTap)
    usleep(35_000)
    up.post(tap: .cghidEventTap)
}

func typeText(_ text: String) throws {
    guard text.count <= 64,
          let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
        throw HelperError.message("macOS could not create the requested text event.")
    }
    let units = Array(text.utf16)
    down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    up.keyboardSetUnicodeString(stringLength: 0, unicodeString: nil)
    down.post(tap: .cghidEventTap)
    usleep(35_000)
    up.post(tap: .cghidEventTap)
}

func click(x: CGFloat, y: CGFloat) throws {
    let point = CGPoint(x: x, y: y)
    CGWarpMouseCursorPosition(point)
    guard let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
          let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) else {
        throw HelperError.message("macOS could not create the requested click.")
    }
    down.post(tap: .cghidEventTap)
    usleep(45_000)
    up.post(tap: .cghidEventTap)
}

func permissions(prompt: Bool) -> [String: Any] {
    let accessibilityOptions = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
    let accessibility = AXIsProcessTrustedWithOptions(accessibilityOptions)
    var screenRecording = CGPreflightScreenCaptureAccess()
    if prompt && !screenRecording { screenRecording = CGRequestScreenCaptureAccess() }
    return ["accessibility": accessibility, "screenRecording": screenRecording]
}

func execute(_ request: [String: Any]) throws -> Any {
    guard let command = request["command"] as? String else { throw HelperError.message("Missing helper command.") }
    switch command {
    case "permissions":
        return permissions(prompt: (request["prompt"] as? Bool) ?? false)
    case "windows":
        return visibleWindows().map(\.json)
    case "window":
        let handle = CGWindowID(UInt32(try number(request, "handle")))
        return window(handle)?.json ?? NSNull()
    case "active":
        return ["handle": Int(activeWindowHandle())]
    case "foreground":
        let handle = CGWindowID(UInt32(try number(request, "handle")))
        guard let record = window(handle) else { throw HelperError.message("The selected Reynolds window is no longer open.") }
        return ["changed": raiseWindow(record)]
    case "capture":
        return ["png": try normalizedPNG(
            x: Int(try number(request, "x")), y: Int(try number(request, "y")),
            width: Int(try number(request, "width")), height: Int(try number(request, "height"))
        )]
    case "automation":
        let handle = CGWindowID(UInt32(try number(request, "handle")))
        guard let record = window(handle) else { throw HelperError.message("The selected Reynolds window is no longer open.") }
        return automationElements(for: record)
    case "automationValue":
        return accessibleValueAt(x: CGFloat(try number(request, "x")), y: CGFloat(try number(request, "y")))
    case "click":
        try click(x: CGFloat(try number(request, "x")), y: CGFloat(try number(request, "y"))); return ["sent": true]
    case "selectAll":
        try postKey(0, flags: .maskCommand); return ["sent": true]
    case "typeText":
        try typeText(try string(request, "text")); return ["sent": true]
    case "f5":
        try postKey(96); return ["sent": true]
    case "shutdown":
        return ["stopped": true]
    default:
        throw HelperError.message("Unsupported macOS helper command.")
    }
}

func respond(id: String, result: Any? = nil, error: String? = nil) {
    var response: [String: Any] = ["id": id, "ok": error == nil]
    if let result { response["result"] = result }
    if let error { response["error"] = error }
    guard let data = try? JSONSerialization.data(withJSONObject: response), let line = String(data: data, encoding: .utf8) else { return }
    print(line)
    fflush(stdout)
}

while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = request["id"] as? String else { continue }
    do {
        let result = try execute(request)
        respond(id: id, result: result)
        if request["command"] as? String == "shutdown" { break }
    } catch {
        respond(id: id, error: error.localizedDescription)
    }
}
