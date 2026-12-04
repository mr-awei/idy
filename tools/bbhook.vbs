' 静默处理 bitbrowser: 协议，仅记录调用方，不弹窗
Set sh = CreateObject("WScript.Shell")
url = ""
If WScript.Arguments.Count > 0 Then url = WScript.Arguments(0)
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""E:\idy\tools\bbhook.ps1"" """ & url & """", 0, False
