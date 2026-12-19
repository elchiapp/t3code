import AppKit
import Foundation

// No key material on the command line, in the log, in preferences or on disk.
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let arguments = CommandLine.arguments
guard arguments.count == 2 else { exit(2) }
let recipientFile = URL(fileURLWithPath: arguments[1])
guard !FileManager.default.fileExists(atPath: recipientFile.path) else { exit(3) }
let wire = FileHandle.standardInput.readDataToEndOfFile()
guard let decoded = try? JSONDecoder().decode([String].self, from: wire), decoded.count == 2,
      decoded[0].hasPrefix("AGE-SECRET-KEY-1"), decoded[1].hasPrefix("age1") else { exit(4) }
let pair = decoded
let window = NSWindow(contentRect: NSRect(x:0,y:0,width:536,height:416), styleMask:[.titled,.closable],backing:.buffered,defer:false)
window.title = "T3 Attested • Recovery setup"
window.isReleasedWhenClosed = false
let pane = window.contentView!
func label(_ text:String,_ top:CGFloat,_ height:CGFloat,_ size:CGFloat = 14,_ weight:NSFont.Weight = .regular) -> NSTextField {
    let v = NSTextField(wrappingLabelWithString:text)
    v.font = .systemFont(ofSize:size,weight:weight)
    v.frame = NSRect(x:32,y:416-top-height,width:472,height:height)
    pane.addSubview(v)
    return v
}
let title = label("Save your recovery key",28,38,24,.semibold)
let lead = label("Create a Secure Note in 1Password called “T3 Attested Recovery”. Paste this key into the note and save it. You’ll need it to read your backups if all your machines are lost.",78,66)
let copy = NSButton(title:"Copy recovery key",target:nil,action:nil)
copy.frame = NSRect(x:26,y:220,width:180,height:34)
pane.addSubview(copy)
let help = label("Copy the key back from your saved note to confirm it.\nOnly the public key will be saved on this Mac.",208,44)
let field = NSSecureTextField(frame:NSRect(x:32,y:120,width:472,height:32))
field.placeholderString = "Paste saved recovery key"
field.usesSingleLineMode = true
pane.addSubview(field)
let info = label("Keep the recovery key private. Never send it in chat.",310,42,12)
info.textColor = .secondaryLabelColor
let finish = NSButton(title:"Verify and enable",target:nil,action:nil)
finish.frame = NSRect(x:321,y:22,width:190,height:34)
finish.keyEquivalent = "\r"
pane.addSubview(finish)
let pb = NSPasteboard.general
final class Setup: NSObject, NSWindowDelegate, NSApplicationDelegate {
    var change:Int?
    func clearCopy() {
        if pb.changeCount == change {pb.clearContents()}
        change = nil
    }
    @objc func copyKey(_ sender:NSButton) {
        pb.clearContents()
        pb.setString(pair[0],forType:.string)
        pb.setData(Data(),forType:NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
        change = pb.changeCount
        sender.title = "Copied • Copy again"
        info.stringValue = "Clipboard clears in 60 seconds. Then copy from the note to verify."
        DispatchQueue.main.asyncAfter(deadline:.now()+60) { [weak self, count=change] in
            if self?.change == count {self?.clearCopy()}
        }
    }
    @objc func verify(_ sender:NSButton) {
        if pb.changeCount == change {
            info.stringValue = "Copy the key again from 1Password to check that it was saved."
            field.stringValue = ""; return
        }
        guard field.stringValue.trimmingCharacters(in:.whitespacesAndNewlines) == pair[0] else {
            info.stringValue = "That key didn’t match. Copy the key from your saved note and try again."
            field.stringValue = ""; return
        }
        do {
            try Data((pair[1]+"\n").utf8).write(to:recipientFile,options:.withoutOverwriting)
        } catch {
            info.stringValue = "Couldn’t save the public key. No existing key was replaced."; return
        }
        field.stringValue = ""
        if pb.string(forType:.string)?.trimmingCharacters(in:.whitespacesAndNewlines) == pair[0] {pb.clearContents()}
        let alert=NSAlert()
        alert.messageText="Recovery key verified"
        alert.informativeText="T3 can now encrypt backups. Keep your 1Password note for recovery."
        alert.runModal()
        app.terminate(nil)
    }
    func windowWillClose(_ notification:Notification){clearCopy(); app.terminate(nil)}
    func applicationWillTerminate(_ notification:Notification){clearCopy()}
}
let delegate=Setup()
app.delegate=delegate
window.delegate=delegate
copy.target=delegate; copy.action=#selector(Setup.copyKey(_:))
finish.target=delegate; finish.action=#selector(Setup.verify(_:))
let bar=NSMenu()
let menu=NSMenu()
let edit=NSMenu()
let first=bar.addItem(withTitle:"Recovery",action:nil,keyEquivalent:"")
first.submenu=menu
menu.addItem(withTitle:"Quit Recovery",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
let second=bar.addItem(withTitle:"Edit",action:nil,keyEquivalent:"")
second.submenu=edit
edit.addItem(withTitle:"Paste",action:#selector(NSText.paste(_:)),keyEquivalent:"v")
edit.addItem(withTitle:"Select All",action:#selector(NSText.selectAll(_:)),keyEquivalent:"a")
app.mainMenu=bar
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps:true)
app.run()
