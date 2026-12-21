# Copyright 2026 RattleForge contributors
# SPDX-License-Identifier: Apache-2.0
#
# Serves this folder at http://localhost:8765/ for the browser test, using only what ships
# with Windows. It listens on localhost alone. Stop it with Ctrl+C.
#
#   powershell -ExecutionPolicy Bypass -File serve.ps1

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$prefix = "http://localhost:8765/"
$types = @{
  ".html" = "text/html; charset=utf-8"; ".mjs" = "text/javascript; charset=utf-8"; ".js" = "text/javascript; charset=utf-8";
  ".json" = "application/json; charset=utf-8"; ".wasm" = "application/wasm"; ".gz" = "application/octet-stream"
}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()
Write-Host "Open $prefix in Chrome. Press Ctrl+C here to stop."
try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath.TrimStart("/"))
    if ($path -eq "") { $path = "index.html" }
    $file = [System.IO.Path]::GetFullPath((Join-Path $root $path))
    $response = $context.Response
    if ($file.StartsWith($root) -and (Test-Path $file -PathType Leaf)) {
      $ext = [System.IO.Path]::GetExtension($file).ToLower()
      $response.ContentType = $(if ($types.ContainsKey($ext)) { $types[$ext] } else { "application/octet-stream" })
      $bytes = [System.IO.File]::ReadAllBytes($file)
      $response.ContentLength64 = $bytes.Length
      $response.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
      $response.StatusCode = 404
    }
    $response.Close()
  }
} finally {
  $listener.Stop()
}
