' dsh-desktop-notify protocol launcher v1
' GUI-subsystem trampoline only. Authorization and state writes stay in protocol-entry.ps1.
Option Explicit
On Error Resume Next

Dim uri, pattern, root, entry, powershell, shell, fso, command, code
If WScript.Arguments.Count <> 1 Then WScript.Quit 11
uri = WScript.Arguments(0)
If Len(uri) < 1 Or Len(uri) > 2048 Then WScript.Quit 12
If InStr(uri, Chr(34)) > 0 Or InStr(uri, Chr(37)) > 0 Then WScript.Quit 13

Set pattern = New RegExp
pattern.Pattern = "^dshnotify:\?token=[0-9A-Fa-f.-]{73}(&decision=[A-Za-z0-9_-]{1,64}(&focus=0)?|&noop=1)$"
If Not pattern.Test(uri) Then WScript.Quit 14

Set shell = CreateObject("WScript.Shell")
root = shell.ExpandEnvironmentStrings("%SystemRoot%")
If Len(root) = 0 Or InStr(root, "%") > 0 Or InStr(root, Chr(34)) > 0 Then WScript.Quit 15
Set fso = CreateObject("Scripting.FileSystemObject")
entry = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "protocol-entry.ps1")
powershell = fso.BuildPath(root, "System32\WindowsPowerShell\v1.0\powershell.exe")
If Not fso.FileExists(powershell) Or Not fso.FileExists(entry) Then WScript.Quit 16

command = Chr(34) & powershell & Chr(34) & " -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & entry & Chr(34) & " " & Chr(34) & uri & Chr(34)
Err.Clear
code = shell.Run(command, 0, True)
If Err.Number <> 0 Then WScript.Quit 17
WScript.Quit code
