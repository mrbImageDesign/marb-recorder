$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut("$env:USERPROFILE\Desktop\MRB Recorder.lnk")
$Shortcut.TargetPath = "$PSScriptRoot\iniciar.bat"
$Shortcut.WorkingDirectory = $PSScriptRoot
$Shortcut.IconLocation = "$PSScriptRoot\icon.ico"
$Shortcut.Description = "MRB Recorder - Grabar y transcribir audio"
$Shortcut.WindowStyle = 1
$Shortcut.Save()
Write-Host "Acceso directo creado en el Escritorio." -ForegroundColor Green
