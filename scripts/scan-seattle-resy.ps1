<#
.SYNOPSIS
  Seattle & Eastside Resy discovery + ToastTab eGift card detector.
  Updates data/restaurants.json and data/restaurants.js without touching your Google Sheets.

.EXAMPLES
  # Check a single restaurant website for ToastTab gift cards right now:
  pwsh ./scripts/scan-seattle-resy.ps1 -CheckSingleUrl "https://thebutcherstable.com"

  # Scan all unchecked restaurants in data/restaurants.json for ToastTab gift card links:
  pwsh ./scripts/scan-seattle-resy.ps1 -ScanExisting

  # Discover new Seattle & Eastside Resy restaurants + scan for ToastTab:
  pwsh ./scripts/scan-seattle-resy.ps1 -DiscoverResy -ScanExisting

  # Regenerate data/restaurants.js from data/restaurants.json (offline):
  pwsh ./scripts/scan-seattle-resy.ps1 -RegenerateJsOnly
#>
[CmdletBinding()]
param(
  [string]$CheckSingleUrl = "",
  [switch]$ScanExisting,
  [switch]$ForceRescan,
  [switch]$DiscoverResy,
  [string]$ResyApiKey = "",
  [string]$ImportJson = "",
  [switch]$DryRun,
  [switch]$RegenerateJsOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RootDir  = Split-Path -Parent $PSScriptRoot
$JsonPath = Join-Path $RootDir "data/restaurants.json"
$JsPath   = Join-Path $RootDir "data/restaurants.js"

function Write-DataJs {
  param([string]$JsonText, [string]$OutFile)
  $js = "// Auto-generated from data/restaurants.json so index.html works over file:// as well as HTTP.`nwindow.__SEATTLE_RESY_DATA__ = $JsonText;`n"
  Set-Content -Path $OutFile -Value $js -Encoding UTF8
}

if ($RegenerateJsOnly) {
  $raw = Get-Content -Path $JsonPath -Raw -Encoding UTF8
  Write-DataJs -JsonText $raw.Trim() -OutFile $JsPath
  Write-Host "[OK] Regenerated $JsPath from $JsonPath" -ForegroundColor Green
  exit 0
}

$BrowserHeaders = @{
  "User-Agent"      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  "Accept"          = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
  "Accept-Language" = "en-US,en;q=0.9"
}

function Fetch-HtmlSafe {
  param([string]$Url)
  try {
    $resp = Invoke-WebRequest -Uri $Url -Headers $BrowserHeaders -TimeoutSec 12 -MaximumRedirection 5 -ErrorAction Stop
    return [string]$resp.Content
  } catch {
    return ""
  }
}

function Test-UrlLive {
  param([string]$Url)
  try {
    $resp = Invoke-WebRequest -Uri $Url -Headers $BrowserHeaders -TimeoutSec 10 -MaximumRedirection 5 -ErrorAction Stop
    if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) {
      # Ensure ToastTab didn't redirect to a generic error / 404 page
      $content = [string]$resp.Content
      if ($content -match "Page Not Found|doesn't exist|not accepting gift card") { return $false }
      return $true
    }
  } catch {}
  return $false
}

function Inspect-WebsiteForToastTab {
  param([string]$WebsiteUrl)

  $result = [ordered]@{
    toastStatus      = "unchecked"
    toastGiftCardUrl = ""
    toastOrderingUrl = ""
    giftCardProvider = "Unknown"
    checkedUrls      = @()
  }

  if ([string]::IsNullOrWhiteSpace($WebsiteUrl)) { return $result }
  $baseUrl = $WebsiteUrl.TrimEnd("/")

  $candidatePages = @($baseUrl)
  $homeHtml = Fetch-HtmlSafe $baseUrl
  $result.checkedUrls += $baseUrl

  if (-not $homeHtml) {
    $result.giftCardProvider = "Unreachable"
    return $result
  }

  # Discover any internal gift-card link on homepage
  $internalGcLinks = [regex]::Matches($homeHtml, 'href=["'']([^"'']*gift[^"'']*)["'']', 'IgnoreCase') |
    ForEach-Object { $_.Groups[1].Value } |
    Select-Object -Unique -First 4

  foreach ($lnk in $internalGcLinks) {
    if ($lnk -match '^https?://') {
      $candidatePages += $lnk
    } elseif ($lnk.StartsWith("/")) {
      $candidatePages += "$baseUrl$lnk"
    }
  }
  $candidatePages += "$baseUrl/gift-cards"
  $candidatePages += "$baseUrl/giftcards"
  $candidatePages = $candidatePages | Select-Object -Unique | Select-Object -First 5

  $combinedHtml = $homeHtml
  foreach ($page in ($candidatePages | Select-Object -Skip 1)) {
    # Direct ToastTab link discovered right in href
    if ($page -match 'toasttab\.com/(?:egiftcards/[^/?#]+|[^/?#]+/giftcards)') {
      $result.toastStatus      = "verified"
      $result.toastGiftCardUrl = $page
      $result.giftCardProvider = "ToastTab"
      return $result
    }
    $html = Fetch-HtmlSafe $page
    if ($html) {
      $result.checkedUrls += $page
      $combinedHtml += "`n" + $html
    }
  }

  # 1) Direct ToastTab eGift card checkout URL
  $gcMatch = [regex]::Match($combinedHtml, 'https?://(?:www\.|order\.)?toasttab\.com/(?:egiftcards/[a-zA-Z0-9_-]+|[a-zA-Z0-9_-]+/giftcards(?:/[a-zA-Z0-9_-]*)?)', 'IgnoreCase')
  if ($gcMatch.Success) {
    $result.toastStatus      = "verified"
    $result.toastGiftCardUrl = $gcMatch.Value
    $result.giftCardProvider = "ToastTab"
    return $result
  }

  # 2) ToastTab online ordering link -> probe giftcards endpoint for same slug
  $ordMatch = [regex]::Match($combinedHtml, 'https?://(?:www\.|order\.)?toasttab\.com/(?:online/)?([a-zA-Z0-9_-]+)(?:/v3)?', 'IgnoreCase')
  if ($ordMatch.Success) {
    $slug = $ordMatch.Groups[1].Value
    $result.toastOrderingUrl = $ordMatch.Value
    if ($slug -notin @("egiftcards", "online", "local", "restaurants", "giftcards")) {
      $probe1 = "https://www.toasttab.com/$slug/giftcards"
      $probe2 = "https://order.toasttab.com/egiftcards/$slug"
      if (Test-UrlLive $probe1) {
        $result.toastStatus      = "verified"
        $result.toastGiftCardUrl = $probe1
        $result.giftCardProvider = "ToastTab"
        return $result
      } elseif (Test-UrlLive $probe2) {
        $result.toastStatus      = "verified"
        $result.toastGiftCardUrl = $probe2
        $result.giftCardProvider = "ToastTab"
        return $result
      }
    }
    $result.toastStatus      = "toast_pos"
    $result.giftCardProvider = "Toast POS (unverified GC)"
    return $result
  }

  # 3) Detect known non-Toast gift card providers
  $otherProviders = [ordered]@{
    "Square"     = 'squareup\.com/gift|square\.site'
    "Paytronix"  = 'paytronix\.com|pxsweb\.com'
    "Giftly"     = 'giftly\.com'
    "CardFoundry"= 'cardfoundry\.com'
    "GiftUp"     = 'giftup\.app'
    "SpotOn"     = 'spoton\.com'
    "Olo"        = 'olo\.com'
    "Shopify"    = 'myshopify\.com.*gift'
    "BentoBox"   = 'getbento\.com'
  }
  foreach ($prov in $otherProviders.Keys) {
    if ($combinedHtml -match $otherProviders[$prov]) {
      $result.toastStatus      = "non_toast"
      $result.giftCardProvider = $prov
      return $result
    }
  }

  $result.toastStatus      = "unchecked"
  $result.giftCardProvider = "Not Detected"
  return $result
}

# Mode 1: Single URL quick test
if ($CheckSingleUrl) {
  Write-Host "Inspecting $CheckSingleUrl for ToastTab gift card checkout..." -ForegroundColor Cyan
  $res = Inspect-WebsiteForToastTab -WebsiteUrl $CheckSingleUrl
  $res | ConvertTo-Json -Depth 4
  exit 0
}

$data = Get-Content -Path $JsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
$byId = @{}
foreach ($r in $data.restaurants) { $byId[$r.id] = $r }

$addedNames = @()
$removedNames = @()

# Mode 2: Optional import from browser-captured Resy JSON
if ($ImportJson -and (Test-Path $ImportJson)) {
  Write-Host "Importing Resy venues from $ImportJson ..." -ForegroundColor Cyan
  $imported = Get-Content -Path $ImportJson -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($v in $imported) {
    if ($v.resyUrl -and $v.resyUrl -match 'exploretock\.com') { continue }
    $slug = ($v.name.ToLower() -replace '[^a-z0-9]+', '-').Trim('-')
    if (-not $byId.ContainsKey($slug)) {
      $newObj = [PSCustomObject]@{
        id               = $slug
        name             = $v.name
        neighborhood     = if ($v.neighborhood) { $v.neighborhood } else { "Seattle" }
        region           = if ($v.region) { $v.region } else { "Seattle" }
        cuisine          = if ($v.cuisine) { $v.cuisine } else { "Restaurant" }
        lat              = if ($v.lat) { [double]$v.lat } else { 47.6145 }
        lng              = if ($v.lng) { [double]$v.lng } else { -122.3351 }
        inSavedSheet     = $false
        isNew            = $true
        firstSeen        = (Get-Date).ToString("yyyy-MM-dd")
        resyUrl          = [string]$v.resyUrl
        mapsUrl          = "https://maps.google.com/?q=$([uri]::EscapeDataString($v.name + ' Seattle WA'))"
        websiteUrl       = [string]$v.websiteUrl
        toastStatus      = "unchecked"
        toastGiftCardUrl = ""
        toastOrderingUrl = ""
        giftCardProvider = "Unchecked"
        notes            = "Imported via scan-seattle-resy.ps1."
      }
      $data.restaurants += $newObj
      $byId[$slug] = $newObj
      $addedNames += $v.name
    }
  }
}

# Mode 3: Discover new Seattle & Eastside Resy restaurants directly from Resy public list APIs
if ($DiscoverResy) {
  $resyHeaders = @{
    "User-Agent" = $BrowserHeaders["User-Agent"]
    "Origin"     = "https://resy.com"
    "Referer"    = "https://resy.com/"
    "Accept"     = "application/json, text/plain, */*"
  }
  if ($ResyApiKey) {
    $resyHeaders["Authorization"] = "ResyAPI api_key=`"$ResyApiKey`""
  }

  $endpoints = @(
    @{ region = "Seattle";  url = "https://api.resy.com/3/cities/seattle-wa/list/new-on-resy?limit=25" },
    @{ region = "Seattle";  url = "https://api.resy.com/3/cities/seattle-wa/list/climbing?limit=25" },
    @{ region = "Eastside"; url = "https://api.resy.com/3/cities/bellevue-wa/list/new-on-resy?limit=25" },
    @{ region = "Eastside"; url = "https://api.resy.com/3/cities/bellevue-wa/list/climbing?limit=25" }
  )

  foreach ($ep in $endpoints) {
    Write-Host "Querying $($ep.url) ..." -ForegroundColor Cyan
    try {
      $resp = Invoke-RestMethod -Uri $ep.url -Headers $resyHeaders -TimeoutSec 15 -ErrorAction Stop
      $venues = if ($resp.venues) { $resp.venues } elseif ($resp.results) { $resp.results } else { @() }
      foreach ($v in $venues) {
        $name = if ($v.name) { [string]$v.name } elseif ($v.venue.name) { [string]$v.venue.name } else { "" }
        if (-not $name) { continue }
        $urlSlug = if ($v.url_slug) { [string]$v.url_slug } elseif ($v.venue.url_slug) { [string]$v.venue.url_slug } else { "" }
        $citySlug = if ($ep.region -eq "Eastside") { "bellevue-wa" } else { "seattle-wa" }
        $id = ($name.ToLower() -replace '[^a-z0-9]+', '-').Trim('-')
        if (-not $byId.ContainsKey($id)) {
          $newSpot = [PSCustomObject]@{
            id               = $id
            name             = $name
            neighborhood     = if ($v.location.neighborhood) { [string]$v.location.neighborhood } else { $ep.region }
            region           = $ep.region
            cuisine          = if ($v.type) { [string]$v.type } else { "Restaurant" }
            lat              = if ($v.location.geo.lat) { [double]$v.location.geo.lat } else { 47.6145 }
            lng              = if ($v.location.geo.lon) { [double]$v.location.geo.lon } else { -122.3351 }
            inSavedSheet     = $false
            isNew            = $true
            firstSeen        = (Get-Date).ToString("yyyy-MM-dd")
            resyUrl          = if ($urlSlug) { "https://resy.com/cities/$citySlug/venues/$urlSlug" } else { "" }
            mapsUrl          = "https://maps.google.com/?q=$([uri]::EscapeDataString($name + ' WA'))"
            websiteUrl       = if ($v.contact.url) { [string]$v.contact.url } else { "" }
            toastStatus      = "unchecked"
            toastGiftCardUrl = ""
            toastOrderingUrl = ""
            giftCardProvider = "Unchecked"
            notes            = "Discovered via Resy $($ep.region) feed."
          }
          $data.restaurants += $newSpot
          $byId[$id] = $newSpot
          $addedNames += $name
          Write-Host "  [+] New Resy venue: $name ($($ep.region))" -ForegroundColor Green
        }
      }
    } catch {
      Write-Warning "Resy API request blocked or requires API key ($($_.Exception.Message)). Pass -ResyApiKey or use -ImportJson from a browser export."
    }
  }
}

# Mode 4: Scan websites for ToastTab gift card checkout links
if ($ScanExisting) {
  $targets = $data.restaurants | Where-Object {
    $_.websiteUrl -and ($ForceRescan -or $_.toastStatus -in @("unchecked", "toast_pos"))
  }
  Write-Host "Scanning $($targets.Count) restaurant website(s) for ToastTab gift cards..." -ForegroundColor Cyan
  foreach ($r in $targets) {
    $res = Inspect-WebsiteForToastTab -WebsiteUrl $r.websiteUrl
    $r.toastStatus      = $res.toastStatus
    $r.giftCardProvider = $res.giftCardProvider
    if ($res.toastGiftCardUrl) { $r.toastGiftCardUrl = $res.toastGiftCardUrl }
    if ($res.toastOrderingUrl) { $r.toastOrderingUrl = $res.toastOrderingUrl }

    $color = if ($res.toastStatus -eq "verified") { "Green" } elseif ($res.toastStatus -eq "toast_pos") { "Yellow" } else { "DarkGray" }
    Write-Host "  [$($res.toastStatus.PadRight(9))] $($r.name) -> $($res.giftCardProvider) $($res.toastGiftCardUrl)" -ForegroundColor $color
  }
}

$today = (Get-Date).ToString("yyyy-MM-dd")
$data.meta.lastScan = $today
if ($addedNames.Count -gt 0 -or $removedNames.Count -gt 0) {
  $histEntry = [PSCustomObject]@{
    date               = $today
    added              = @($addedNames)
    removed            = @($removedNames)
    toastVerifiedCount = @($data.restaurants | Where-Object { $_.toastStatus -eq "verified" }).Count
    notes              = "Automated scan completed."
  }
  $data.scanHistory = @($histEntry) + @($data.scanHistory)
}

if ($DryRun) {
  Write-Host "`n[DRY RUN] No files written." -ForegroundColor Yellow
  exit 0
}

$jsonOut = $data | ConvertTo-Json -Depth 10
Set-Content -Path $JsonPath -Value $jsonOut -Encoding UTF8
Write-DataJs -JsonText $jsonOut -OutFile $JsPath

Write-Host "`n[DONE] Updated $JsonPath and $JsPath." -ForegroundColor Green
