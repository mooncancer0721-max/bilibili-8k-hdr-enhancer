<#
  打包脚本 —— 生成可直接上传商店 / 直接拖进 chrome://extensions 的 zip

  用法（在本目录下）：
    pwsh -File build.ps1                  # 输出到 dist/
    pwsh -File build.ps1 -OutDir D:\pkgs  # 自定义输出目录

  版本号只有一个来源：manifest.json。改了版本号直接跑，文件名自动跟着变，
  不会再出现"弹窗写着 v1.1.1、manifest 是 1.2.0"这种事。
#>
param(
  [string]$OutDir = "dist"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = $PSScriptRoot
$manifestPath = Join-Path $root "manifest.json"
if (-not (Test-Path $manifestPath)) { throw "找不到 manifest.json：$manifestPath" }

$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
$rawName = $manifest.name
if ($rawName -match '^__MSG_(.+)__$' -and $manifest.default_locale) {
  $msgKey = $Matches[1]
  $msgPath = Join-Path $root "_locales/$($manifest.default_locale)/messages.json"
  if (Test-Path $msgPath) {
    $msgs = Get-Content $msgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($msgs.$msgKey -and $msgs.$msgKey.message) { $rawName = $msgs.$msgKey.message }
  }
}
$slug = ($rawName -replace '[\\/:*?"<>|\s]', '-')

if (-not [System.IO.Path]::IsPathRooted($OutDir)) { $OutDir = Join-Path $root $OutDir }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$zipPath = Join-Path $OutDir "$slug-v$version.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

# 需要打进包里的：扩展运行时真正会读到的文件
$patterns = @(
  "manifest.json",
  "*.js", "*.css", "*.html",
  "README.md", "CHANGELOG.md"
)

$excludeRootFiles = @("diag.html", "diag.js", "unit-test.js")
$files = @()
foreach ($p in $patterns) {
  $full = Join-Path $root $p
  if ($p -match "\*") {
    $files += Get-ChildItem -Path (Split-Path $full -Parent) -Filter (Split-Path $full -Leaf) -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -notin $excludeRootFiles -and $_.Name -notmatch '(?i)-test\.js$' }
  } elseif (Test-Path $full -PathType Leaf) {
    $files += Get-Item $full
  }
}
$iconDir = Join-Path $root "icons"
if (Test-Path $iconDir) {
  # 只打运行时用到的图标；icons/icon_source.png 这类设计源文件不该进包
  $files += Get-ChildItem $iconDir -File -Filter "icon*.png" | Where-Object { $_.Name -notmatch "_source" }
}

# 子目录里的运行时文件必须显式收集：dl/ 放权重与推理管线，manifest 直接引用了它，
# 靠上面的通配符只会匹配根目录，打出来的包会缺文件（v1.6.0 第一次打包就漏了整条 DL 链）。
# 白名单而不是黑名单：dl/ 下还有 3.3GB 的训练数据与 .py 脚本，递归收集会把整个数据集塞进包
$runtimeFiles = @(
  "dl/srnet.js",
  "dl/dl-pass.js"
)
foreach ($rel in $runtimeFiles) {
  $full = Join-Path $root $rel
  if (Test-Path $full -PathType Leaf) { $files += Get-Item $full }
}
$assetsDir = Join-Path $root "assets"
if (Test-Path $assetsDir) {
  # 背景光斑等运行时图片（v1.9.1 起 options.html 直接引用）
  $files += Get-ChildItem $assetsDir -File -Filter "*.png" | Where-Object { $_.Name -notmatch "_source" }
}

$weightsDir = Join-Path $root "dl/weights"
if (Test-Path $weightsDir) {
  $files += Get-ChildItem $weightsDir -File | Where-Object { $_.Extension -in @(".bin", ".json") }
}

$localesDir = Join-Path $root "_locales"
if (Test-Path $localesDir) {
  $files += Get-ChildItem $localesDir -Recurse -File -Filter "*.json"
}

$files = $files | Sort-Object FullName -Unique
if (-not $files) { throw "没有可打包的文件" }

$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($root.Length).TrimStart('\', '/') -replace '\\', '/'
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $zip, $f.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal
    )
  }
} finally {
  $zip.Dispose()
}

# 校验：zip 里必须有 manifest.json，且版本号和源文件一致
$check = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $names = $check.Entries | ForEach-Object { $_.FullName }
  if ($names -notcontains "manifest.json") { throw "打包结果里没有 manifest.json" }
  $entry = $check.Entries | Where-Object { $_.FullName -eq "manifest.json" }
  $reader = New-Object System.IO.StreamReader($entry.Open())
  $zipped = $reader.ReadToEnd() | ConvertFrom-Json
  $reader.Close()
  if ($zipped.version -ne $version) { throw "包内版本 $($zipped.version) 与源文件 $version 不一致" }

  # manifest 点名的脚本/资源一个都不能少——缺了扩展直接加载失败，而 zip 本身看不出问题
  $declared = @()
  foreach ($cs in $zipped.content_scripts) { if ($cs.js) { $declared += $cs.js } }
  foreach ($war in $zipped.web_accessible_resources) { if ($war.resources) { $declared += $war.resources } }
  $missing = @()
  foreach ($d in $declared) {
    if ($d -match "\*") {
      $prefix = ($d -split "\*")[0]
      $hit = $names | Where-Object { $_.StartsWith($prefix) }
      if (-not $hit) { Write-Host "   ⚠ manifest 声明的 $d 在包里没有任何匹配（权重还没训练好？）" -ForegroundColor Yellow }
      continue
    }
    if ($names -notcontains $d) { $missing += $d }
  }
  if ($missing) { throw "包里缺少 manifest 引用的文件：$($missing -join ', ')" }
} finally {
  $check.Dispose()
}

$size = [math]::Round((Get-Item $zipPath).Length / 1KB, 1)
Write-Host "✅ 已生成 $zipPath" -ForegroundColor Green
Write-Host "   版本 $version · $($files.Count) 个文件 · $size KB"
