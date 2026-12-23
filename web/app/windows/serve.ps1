# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Shows the RattleForge page in this folder's "page" folder at http://localhost:8790/, with only what
# ships with Windows. Only this computer can reach it. "Open RattleForge.cmd" starts it.
# The address stays the same each time, because the browser keeps your programs by address.

$root = [System.IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "page"))
$address = "http://localhost:8790/"
$types = @{
  ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript; charset=utf-8"; ".mjs" = "text/javascript; charset=utf-8"
  ".css" = "text/css; charset=utf-8"; ".json" = "application/json; charset=utf-8"; ".svg" = "image/svg+xml"
  ".webmanifest" = "application/manifest+json"; ".png" = "image/png"; ".woff2" = "font/woff2"; ".gz" = "application/octet-stream"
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
  Write-Host "RattleForge seems to be open already, so here it is again: $address"
  Write-Host "If you wanted a newer version, close the older one's small window first, then try again."
  Write-Host "If the page doesn't load, another program uses this address. Restart Windows, then try again."
  Open-Page
  Read-Host "Press Enter to close"
  exit 1
}
Write-Host ""
Write-Host "  RattleForge is open at $address"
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
      # Programs run on shared memory, which browsers allow only with the first two of these.
      $response.Headers.Add("Cross-Origin-Opener-Policy", "same-origin")
      $response.Headers.Add("Cross-Origin-Embedder-Policy", "require-corp")
      $response.Headers.Add("X-Content-Type-Options", "nosniff")
      $response.Headers.Add("Cache-Control", "no-cache")
      if ($file.StartsWith($root + "\") -and (Test-Path -LiteralPath $file -PathType Leaf)) {
        $extension = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
        $response.ContentType = $(if ($types.ContainsKey($extension)) { $types[$extension] } else { "application/octet-stream" })
        $bytes = [System.IO.File]::ReadAllBytes($file)
        $response.ContentLength64 = $bytes.Length
        $response.OutputStream.Write($bytes, 0, $bytes.Length)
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
