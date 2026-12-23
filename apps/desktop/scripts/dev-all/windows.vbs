' Start one local worker without allocating a visible terminal, even at startup.
Option Explicit
Dim shell, files, source, root, jobs, job, node, part, status
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
source = files.GetParentFolderName(WScript.ScriptFullName)
root = shell.ExpandEnvironmentStrings("%USERPROFILE%")
node = root & "\UuliWindows\node-v24.22.2-win-arm64\node.exe"
If Not files.FileExists(node) Then WScript.Quit 2
root = root & "\.uuli-dev-all"
If Not files.FolderExists(root) Then files.CreateFolder root
jobs = root & "\jobs"
If Not files.FolderExists(jobs) Then files.CreateFolder jobs
job = jobs & "\" & files.GetFileName(source)
files.CreateFolder job
For Each part In Array("windows-job.mjs", "state.mjs", "request.json")
  files.CopyFile source & "\" & part, job & "\" & part, False
Next
files.CopyFile job & "\request.json", source & "\started.json", False
shell.CurrentDirectory = job
status = shell.Run("""" & node & """ windows-job.mjs", 0, True)
shell.CurrentDirectory = root
If files.FileExists(job & "\result.json") Then
  files.CopyFile job & "\result.json", source & "\result.tmp", False
  files.MoveFile source & "\result.tmp", source & "\result.json"
End If
files.DeleteFolder job, True
WScript.Quit status
