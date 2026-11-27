# Cho web server trạm đo lũ tự chạy khi đăng nhập Windows (Task Scheduler), chạy ẩn, tự chạy lại nếu bị tắt.
#   powershell -ExecutionPolicy Bypass -File web\scripts\autostart.ps1 install     cài và chạy ngay
#   powershell -ExecutionPolicy Bypass -File web\scripts\autostart.ps1 uninstall   dừng và gỡ
#   powershell -ExecutionPolicy Bypass -File web\scripts\autostart.ps1 status      xem trạng thái
# Nhật ký server ghi vào web\data\server.log
param([ValidateSet('install', 'uninstall', 'status')][string]$Action = 'status')

$TaskName = 'TramDoLu'
$WebDir = Split-Path $PSScriptRoot -Parent   # thư mục web/ (script nằm trong web/scripts/)
$Log = Join-Path $WebDir 'data\server.log'

function Stop-Server {
    # Chỉ dừng tiến trình node đang chạy server.js của thư mục này
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -match 'server\.js' -and ((Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).Path) } |
        ForEach-Object {
            $listen = Get-NetTCPConnection -OwningProcess $_.ProcessId -State Listen -ErrorAction SilentlyContinue
            if ($listen) { Stop-Process -Id $_.ProcessId -Force; Write-Host "Da dung server cu (PID $($_.ProcessId))" }
        }
}

switch ($Action) {
    'install' {
        Get-Command node -ErrorAction Stop | Out-Null   # báo lỗi sớm nếu chưa cài Node.js
        $runner = Join-Path $PSScriptRoot 'run-server.cmd'      # cmd ghi nhật ký UTF-8; chạy qua powershell ẩn để không hiện cửa sổ
        $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -Command `"& '$runner'`""
        $trg = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
        $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
            -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger $trg -Settings $set -Force `
            -Description 'Web server tram do lu ESP32 (node server.js)' | Out-Null
        Stop-Server
        Start-ScheduledTask -TaskName $TaskName
        Write-Host "Da cai tac vu '$TaskName': server chay ngay va moi lan dang nhap Windows. Nhat ky: $Log"
    }
    'uninstall' {
        if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
            Write-Host "Da go tac vu '$TaskName'"
        } else { Write-Host "Chua cai tac vu '$TaskName'" }
        Stop-Server
    }
    'status' {
        $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($t) { $i = $t | Get-ScheduledTaskInfo; Write-Host "Tac vu: $($t.State) | lan chay cuoi: $($i.LastRunTime) | ket qua: $($i.LastTaskResult)" }
        else { Write-Host 'Chua cai tu dong chay' }
        $l = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
        Write-Host ($(if ($l) { "Server dang nghe cong 3000 (PID $($l.OwningProcess))" } else { 'Khong co server nao nghe cong 3000' }))
    }
}
