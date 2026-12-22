# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Shows the proof test in this folder's "page" folder at http://localhost:8791/, with only what
# ships with Windows. Only this computer can reach it. "Open proof test.cmd" starts it.
# The address stays the same each time, because the browser keeps the library by address.
# It also tells the page how much memory Chrome and Edge use, which a page itself cannot see.

$root = [System.IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "page"))
$address = "http://localhost:8791/"
$types = @{
  ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript; charset=utf-8"; ".mjs" = "text/javascript; charset=utf-8"
  ".css" = "text/css; charset=utf-8"; ".json" = "application/json; charset=utf-8"; ".svg" = "image/svg+xml"
  ".txt" = "text/plain; charset=utf-8"; ".wasm" = "application/wasm"
}

function Get-MemoryNow {
  $browser = (Get-Process -Name chrome, msedge -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum).Sum
  if ($null -eq $browser) { $browser = 0 }
  $pc = Get-CimInstance -ClassName Win32_OperatingSystem
  # (Windows counts these two in KB)
  return '{{"browser":{0},"total":{1},"free":{2}}}' -f [int64]$browser, ([int64]$pc.TotalVisibleMemorySize * 1024), ([int64]$pc.FreePhysicalMemory * 1024)
}

function Open-Page {
  try { Start-Process "chrome.exe" $address -ErrorAction Stop } catch { Start-Process $address }
}

if (-not (Test-Path (Join-Path $root "index.html") -PathType Leaf)) {
  Write-Host "The page folder is missing. Extract the whole zip first, then open this file from the extracted folder."
  Read-Host "Press Enter to close"
  exit 1
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($address)
try { $listener.Start() } catch {
  Write-Host "The proof test seems to be open already, so here it is again: $address"
  Write-Host "If you wanted a newer version, close the older one's small window first, then try again."
  Write-Host "If the page doesn't load, another program uses this address. Restart Windows, then try again."
  Open-Page
  Read-Host "Press Enter to close"
  exit 1
}
Write-Host ""
Write-Host "  The proof test is open at $address"
Write-Host "  Keep this window open while you use it. Close it when you are done."
Write-Host ""
Open-Page

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response
    try {
      $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath).TrimStart("/")
      if ($path -eq "") { $path = "index.html" }
      $file = [System.IO.Path]::GetFullPath((Join-Path $root $path))
      $response.Headers.Add("Cross-Origin-Opener-Policy", "same-origin")
      $response.Headers.Add("Cross-Origin-Embedder-Policy", "require-corp")
      $response.Headers.Add("X-Content-Type-Options", "nosniff")
      $response.Headers.Add("Cache-Control", "no-cache")
      $extension = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
      # The two large files are packed, and the browser unpacks them.
      if ($file.StartsWith($root + "\") -and (Test-Path -LiteralPath ($file + ".zst") -PathType Leaf)) {
        $file = $file + ".zst"
        $response.Headers.Add("Content-Encoding", "zstd")
      }
      if ($path -eq "memory") {
        $response.ContentType = "application/json; charset=utf-8"
        $bytes = [System.Text.Encoding]::UTF8.GetBytes((Get-MemoryNow))
        $response.ContentLength64 = $bytes.Length
        $response.OutputStream.Write($bytes, 0, $bytes.Length)
      } elseif ($file.StartsWith($root + "\") -and (Test-Path -LiteralPath $file -PathType Leaf)) {
        $response.ContentType = $(if ($types.ContainsKey($extension)) { $types[$extension] } else { "application/octet-stream" })
        $stream = [System.IO.File]::OpenRead($file)
        try {
          $response.ContentLength64 = $stream.Length
          $stream.CopyTo($response.OutputStream, 1048576)
        } finally { $stream.Dispose() }
      } else {
        $response.StatusCode = 404
      }
      $response.Close()
    } catch {
      # The browser went away in the middle of an answer. The next request is fine.
      try { $response.Abort() } catch { }
    }
  }
} finally {
  $listener.Stop()
}
