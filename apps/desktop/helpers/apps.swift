// Read-only app discovery. Never starts an app or opens the supplied document.
import AppKit

let fm = FileManager.default
let workspace = NSWorkspace.shared
let args = Array(CommandLine.arguments.dropFirst())
let target = args.first.map { URL(fileURLWithPath: $0) }
let handlers = target.map { Set(workspace.urlsForApplications(toOpen: $0).map { $0.resolvingSymlinksInPath().path }) }
let roots = fm.urls(for: .applicationDirectory, in: [.localDomainMask, .systemDomainMask, .userDomainMask])
var paths = Set<String>()
for root in roots {
    guard let children = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey],
                                      options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
    for case let url as URL in children where url.pathExtension.lowercased() == "app" {
        paths.insert(url.resolvingSymlinksInPath().path)
        children.skipDescendants()
    }
}
paths.insert("/System/Library/CoreServices/Finder.app")
// Include registered applications installed elsewhere, without enumerating personal documents.
let extra = (try? JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())) ?? []
let running = workspace.runningApplications.compactMap { $0.bundleURL?.path }
for path in Set(extra + running) where path.hasSuffix(".app") && !path.contains(".app/") {
    let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
    if paths.contains(url.path) || !url.isFileURL { continue }
    guard let id = Bundle(url: url)?.bundleIdentifier,
          workspace.urlsForApplications(withBundleIdentifier: id).contains(where: { $0.resolvingSymlinksInPath().path == url.path }) else { continue }
    paths.insert(url.path)
}

struct Installed: Encodable {
    let name, bundle, path, version: String
    let accepts: Bool
}
var apps = [Installed]()
for path in paths.sorted() {
    let url = URL(fileURLWithPath: path)
    guard let app = Bundle(url: url), let id = app.bundleIdentifier, !id.isEmpty,
          (app.object(forInfoDictionaryKey: "CFBundlePackageType") as? String == "APPL" || path == "/System/Library/CoreServices/Finder.app"),
          let exe = app.executableURL?.resolvingSymlinksInPath(),
          exe.path.hasPrefix(path + "/Contents/MacOS/"), fm.isExecutableFile(atPath: exe.path),
          let attrs = try? fm.attributesOfItem(atPath: exe.path),
          let inode = attrs[.systemFileNumber] as? NSNumber, let date = attrs[.modificationDate] as? Date
    else { continue }
    let name = (app.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
        ?? (app.object(forInfoDictionaryKey: "CFBundleName") as? String)
        ?? url.deletingPathExtension().lastPathComponent
    let version = "\(inode):\(date.timeIntervalSince1970)"
    apps.append(Installed(name: name, bundle: id, path: path, version: version,
                          accepts: path == "/System/Library/CoreServices/Finder.app" || (handlers?.contains(path) ?? true)))
}
FileHandle.standardOutput.write(try JSONEncoder().encode(apps))
