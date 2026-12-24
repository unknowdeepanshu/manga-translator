# Launch the Koma backend with the intended venv interpreter.
#
# Why this exists: OCR runs in-process, so the server only sees paddleocr
# when uvicorn itself is started from backend\.venv. A bare `python`
# resolves to the global interpreter (C:\Python314\python.exe on this
# machine), and a stray server started that way keeps owning port 8001
# even after the correct venv server is launched in another terminal.
# This script refuses to start a second server on a busy port instead of
# silently competing with the wrong-interpreter process.
$ErrorActionPreference = "Stop"

$BackendDir = $PSScriptRoot
$Python = Join-Path $BackendDir ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "Intended interpreter not found: $Python (create backend\.venv with Python 3.11 first)"
}

$Port = 8001
$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    $owner = $listener | Select-Object -First 1 -ExpandProperty OwningProcess
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue
    $parent = if ($proc) { Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)" -ErrorAction SilentlyContinue }
    Write-Host "Port $Port is already in use by PID ${owner}:"
    Write-Host "  $($proc.ExecutablePath) $($proc.CommandLine)"
    if ($parent -and $parent.ExecutablePath -eq $Python) {
        # Windows venv stub: backend\.venv\Scripts\python.exe launches the
        # base interpreter as a child, so the listening PID shows the base
        # python path even though sys.executable inside is the venv python.
        Write-Host "That parent ($($parent.ExecutablePath)) is this backend's"
        Write-Host "venv interpreter, so the correct Koma server is ALREADY RUNNING"
        Write-Host "at http://127.0.0.1:$Port - you do not need to start another one."
        Write-Host "To restart it in this terminal instead: stop PID $owner"
        Write-Host "(taskkill /PID $owner /T /F) and run .\run.cmd again."
    } else {
        Write-Host "That is NOT a backend\.venv server (its parent is not $Python)."
        Write-Host "Requests to 127.0.0.1:$Port go to it, not to this backend. Stop"
        Write-Host "PID $owner first (taskkill /PID $owner /T /F), then run .\run.cmd again."
        Write-Host "Tip: GET http://127.0.0.1:$Port/api/v1/health shows ocr.runtime.python_executable for whoever owns the port."
    }
    exit 1
}

Write-Host "Verifying paddleocr in $Python ..."
& $Python -c "import sys, importlib.util; print('PYTHON EXECUTABLE:', sys.executable); print('PADDLEOCR SPEC:', importlib.util.find_spec('paddleocr'))"
if ($LASTEXITCODE -ne 0) { throw "Interpreter check failed" }

Set-Location $BackendDir
# No --reload: a single process makes the owning interpreter unambiguous.
# Thread/process pools (jobs, inpaint) inherit this same sys.executable.
& $Python -m uvicorn app.main:app --host 127.0.0.1 --port $Port
