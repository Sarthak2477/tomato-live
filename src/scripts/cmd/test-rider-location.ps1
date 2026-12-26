param(
    [Parameter(Mandatory = $true)]
    [string]$RiderId,

    [Parameter(Mandatory = $true)]
    [string]$Email,

    [Parameter(Mandatory = $true)]
    [string]$Password,

    [string]$BaseUrl = "http://localhost:3000",

    [string]$RedisContainer = "tomato-redis",

    [double]$Latitude = 19.9975,

    [double]$Longitude = 73.7898
)

$ErrorActionPreference = "Stop"

if ($RiderId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') {
    throw "RiderId must be the rider profile UUID."
}

function Invoke-RedisCli {
    param([string[]]$Arguments)

    $output = & docker exec $RedisContainer redis-cli --raw @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Redis CLI failed: $($Arguments -join ' ')"
    }

    return ($output -join "`n").Trim()
}

function Assert-Equal {
    param(
        [string]$Name,
        [string]$Expected,
        [string]$Actual
    )

    if ($Expected -ne $Actual) {
        throw "$Name mismatch. Expected '$Expected'; got '$Actual'."
    }

    Write-Host "PASS: $Name" -ForegroundColor Green
}

Write-Host "[1/5] Signing in rider..." -ForegroundColor Cyan
$credentials = @{
    email = $Email
    password = $Password
} | ConvertTo-Json -Compress

$auth = Invoke-RestMethod `
    -Method Post `
    -Uri "$BaseUrl/api/auth/login" `
    -ContentType "application/json" `
    -Body $credentials

if ([string]::IsNullOrWhiteSpace($auth.access_token)) {
    throw "Login response did not contain access_token."
}

$headers = @{ Authorization = "Bearer $($auth.access_token)" }
$locationUrl = "$BaseUrl/api/riders/$RiderId/location"

Write-Host "[2/5] Checking invalid coordinates are rejected..." -ForegroundColor Cyan
$invalidStatus = 0
try {
    Invoke-RestMethod `
        -Method Post `
        -Uri $locationUrl `
        -Headers $headers `
        -ContentType "application/json" `
        -Body (@{ lat = 91; lng = $Longitude } | ConvertTo-Json -Compress) | Out-Null
} catch {
    if ($_.Exception.Response) {
        $invalidStatus = [int]$_.Exception.Response.StatusCode
    } else {
        throw
    }
}

Assert-Equal -Name "Invalid latitude returns HTTP 400" -Expected "400" -Actual "$invalidStatus"

Write-Host "[3/5] Sending a valid location and checking Redis..." -ForegroundColor Cyan
$body = @{ lat = $Latitude; lng = $Longitude } | ConvertTo-Json -Compress
$result = Invoke-RestMethod `
    -Method Post `
    -Uri $locationUrl `
    -Headers $headers `
    -ContentType "application/json" `
    -Body $body

Assert-Equal -Name "Location response success" -Expected "True" -Actual "$($result.success)"
Assert-Equal -Name "Location response rider ID" -Expected $RiderId -Actual "$($result.rider_id)"
Assert-Equal -Name "Location response latitude" -Expected "$Latitude" -Actual "$($result.lat)"
Assert-Equal -Name "Location response longitude" -Expected "$Longitude" -Actual "$($result.lng)"

$geoOutput = & docker exec $RedisContainer redis-cli --json GEOPOS riders:locations $RiderId
if ($LASTEXITCODE -ne 0) {
    throw "Redis CLI failed: GEOPOS riders:locations $RiderId"
}

$geoJson = ($geoOutput -join "").Trim()
$geoPositions = ConvertFrom-Json -InputObject $geoJson
if ($null -eq $geoPositions -or $null -eq $geoPositions[0]) {
    throw "Redis GEO position was not written for rider $RiderId."
}

$geoPosition = @($geoPositions[0])
$actualLongitude = [double]$geoPosition[0]
$actualLatitude = [double]$geoPosition[1]
if (
    [math]::Abs($actualLongitude - $Longitude) -gt 0.0001 -or
    [math]::Abs($actualLatitude - $Latitude) -gt 0.0001
) {
    throw "Redis GEO position mismatch. Expected ($Longitude, $Latitude); got ($actualLongitude, $actualLatitude)."
}
Write-Host "PASS: Redis GEO position exists ($actualLongitude, $actualLatitude)" -ForegroundColor Green

$lastSeen = Invoke-RedisCli @("ZSCORE", "riders:last_seen", $RiderId)
if ([string]::IsNullOrWhiteSpace($lastSeen)) {
    throw "Redis last-seen score was not written for rider $RiderId."
}
Write-Host "PASS: Redis last-seen score exists ($lastSeen)" -ForegroundColor Green

$stateOutput = Invoke-RedisCli @("HGETALL", "rider:$RiderId`:state")
$stateLines = @($stateOutput -split "`n")
$state = @{}
for ($index = 0; $index + 1 -lt $stateLines.Count; $index += 2) {
    $state[$stateLines[$index]] = $stateLines[$index + 1]
}

Assert-Equal -Name "Redis state latitude" -Expected "$Latitude" -Actual "$($state.lat)"
Assert-Equal -Name "Redis state longitude" -Expected "$Longitude" -Actual "$($state.lng)"

$ttl = [int](Invoke-RedisCli @("TTL", "rider:$RiderId`:state"))
if ($ttl -lt 1 -or $ttl -gt 120) {
    throw "Expected rider state TTL in 1..120 seconds; got $ttl."
}
Write-Host "PASS: Rider state TTL is $ttl seconds" -ForegroundColor Green

Write-Host "[4/5] Aging rider heartbeat and waiting for scheduled cleanup..." -ForegroundColor Cyan
$staleTimestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - 61
Invoke-RedisCli @("ZADD", "riders:last_seen", "$staleTimestamp", $RiderId) | Out-Null

$removed = $false
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    Start-Sleep -Seconds 1
    $lastSeen = Invoke-RedisCli @("ZSCORE", "riders:last_seen", $RiderId)
    $geo = Invoke-RedisCli @("GEOPOS", "riders:locations", $RiderId)
    $stateExists = Invoke-RedisCli @("EXISTS", "rider:$RiderId`:state")

    if (
        [string]::IsNullOrWhiteSpace($lastSeen) -and
        [string]::IsNullOrWhiteSpace($geo) -and
        $stateExists -eq "0"
    ) {
        $removed = $true
        break
    }
}

if (-not $removed) {
    throw "Cleanup did not remove stale rider Redis data within 20 seconds. Ensure the API and rider cleanup scheduler/worker are running."
}
Write-Host "PASS: Cleanup removed last-seen, GEO, and state entries" -ForegroundColor Green

Write-Host "[5/5] Sending a fresh location to restore rider availability..." -ForegroundColor Cyan
$restored = Invoke-RestMethod `
    -Method Post `
    -Uri $locationUrl `
    -Headers $headers `
    -ContentType "application/json" `
    -Body $body

Assert-Equal -Name "Fresh location restores rider" -Expected "True" -Actual "$($restored.success)"

Write-Host "`nRider location E2E checks completed successfully." -ForegroundColor Green
Write-Host "Nearest-rider ordering is not tested here because the current app has no HTTP search endpoint."
Write-Host "The current location writer stores lat/lng; load/capacity fields are outside this endpoint's state update."
