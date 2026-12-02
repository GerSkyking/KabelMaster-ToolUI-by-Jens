# Erzeugt .env aus .env.example mit zufälligen Geheimnissen (SECRET_KEY, POSTGRES_PASSWORD, ADMIN_PASSWORD).
# Aufruf im Projektordner:  powershell -ExecutionPolicy Bypass -File deploy\make_env.ps1 [-BaseUrl https://listen.example.org]
# Das Admin-Passwort wird einmal angezeigt - danach in der App unter "Konto" ändern. Eine vorhandene .env wird nicht überschrieben.
param([string]$BaseUrl = "http://localhost:8000")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root ".env"
if (Test-Path $target) { Write-Host ".env existiert schon - nichts geändert."; exit 0 }
function New-Secret([int]$bytes) { $b = New-Object byte[] $bytes; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString("x2") }) -join "" }
$admin = (New-Secret 8)
$text = Get-Content (Join-Path $root ".env.example") -Raw -Encoding UTF8
$text = $text -replace "(?m)^SECRET_KEY=.*$", "SECRET_KEY=$(New-Secret 32)"
$text = $text -replace "(?m)^POSTGRES_PASSWORD=.*$", "POSTGRES_PASSWORD=$(New-Secret 24)"
$text = $text -replace "(?m)^ADMIN_PASSWORD=.*$", "ADMIN_PASSWORD=$admin-Aa1"
$text = $text -replace "(?m)^BASE_URL=.*$", "BASE_URL=$BaseUrl"
if ($BaseUrl.StartsWith("https://")) { $text = $text -replace "(?m)^COOKIE_SECURE=\w+", "COOKIE_SECURE=true" }
[IO.File]::WriteAllText($target, $text, (New-Object Text.UTF8Encoding $false))
Write-Host ".env erstellt. Admin-Benutzer 'admin', Passwort: $admin-Aa1"
Write-Host "Start:  docker compose up -d --build     (abgespeckt: docker compose --profile light up -d)"
