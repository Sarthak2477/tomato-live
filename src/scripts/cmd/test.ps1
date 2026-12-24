param(
    [Parameter(Mandatory = $false)]
    [string]$RestaurantId,

    [Parameter(Mandatory = $false)]
    [string]$ProductId
)

$ErrorActionPreference = "Stop"

# ==========================================
# CONFIGURATION
# ==========================================

$baseUrl = "http://localhost:3000"

$email = "test@example.com"
$password = "Password123"

if ([string]::IsNullOrWhiteSpace($RestaurantId)) {
    $RestaurantId = "<RESTAURANT_UUID>"
}

if ([string]::IsNullOrWhiteSpace($ProductId)) {
    $ProductId = "<PRODUCT_UUID>"
}

# ==========================================
# HELPER: API REQUEST
# ==========================================

function Invoke-CurlRequest {
    param(
        [string]$Method,
        [string]$Url,
        [string[]]$Headers = @(),
        [string]$Body = $null
    )

    $headerTable = @{

    }

    foreach ($header in $Headers) {
        $separatorIndex = $header.IndexOf(':')

        if ($separatorIndex -le 0) {
            throw "Invalid header: $header"
        }

        $name = $header.Substring(0, $separatorIndex).Trim()
        $value = $header.Substring($separatorIndex + 1).Trim()
        $headerTable[$name] = $value
    }

    $parameters = @{
        Method = $Method
        Uri = $Url
        Headers = $headerTable
    }

    if (-not [string]::IsNullOrWhiteSpace($Body)) {
        $parameters.Body = $Body
        $parameters.ContentType = "application/json"
    }

    return Invoke-RestMethod @parameters
}

# ==========================================
# STEP 1: AUTHENTICATION
# ==========================================

Write-Host "`n[1/5] Authenticating..." -ForegroundColor Cyan

$credentials = @{
    email = $email
    password = $password
} | ConvertTo-Json -Compress

try {
    $auth = Invoke-CurlRequest `
        -Method "POST" `
        -Url "$baseUrl/api/auth/register" `
        -Headers @("Content-Type: application/json") `
        -Body $credentials

    Write-Host "Registration successful."
}
catch {
    Write-Host "Registration unsuccessful. Trying login..." -ForegroundColor Yellow

    $auth = Invoke-CurlRequest `
        -Method "POST" `
        -Url "$baseUrl/api/auth/login" `
        -Headers @("Content-Type: application/json") `
        -Body $credentials

    Write-Host "Login successful."
}

$token = $auth.access_token

if ([string]::IsNullOrWhiteSpace($token)) {
    throw "Authentication failed: access_token missing from response."
}

Write-Host "Authentication verified." -ForegroundColor Green

# ==========================================
# STEP 2: CREATE ORDER
# ==========================================

Write-Host "`n[2/5] Creating order..." -ForegroundColor Cyan

$orderBody = @{
    restaurantId = $RestaurantId
    items = @(
        @{
            productId = $ProductId
            quantity = 1
        }
    )
} | ConvertTo-Json -Depth 5 -Compress

$idempotencyKey = [guid]::NewGuid().ToString()

$order = Invoke-CurlRequest `
    -Method "POST" `
    -Url "$baseUrl/api/orders" `
    -Headers @(
        "Authorization: Bearer $token",
        "Content-Type: application/json",
        "Idempotency-Key: $idempotencyKey"
    ) `
    -Body $orderBody

if ([string]::IsNullOrWhiteSpace($order.id)) {
    throw "Order creation response does not contain an order ID. Response: $($order | ConvertTo-Json -Depth 5)"
}

$orderId = $order.id

Write-Host "Order created successfully." -ForegroundColor Green
Write-Host "Order ID: $orderId"

# ==========================================
# STEP 3: FETCH ORDER DETAILS
# ==========================================

Write-Host "`n[3/5] Fetching order details..." -ForegroundColor Cyan

$orderDetails = Invoke-CurlRequest `
    -Method "GET" `
    -Url "$baseUrl/api/orders/$orderId" `
    -Headers @("Authorization: Bearer $token")

if ($null -eq $orderDetails.totalAmount) {
    throw "Order response does not contain totalAmount. Response: $($orderDetails | ConvertTo-Json -Depth 5)"
}

# ==========================================
# STEP 4: CONVERT AMOUNT TO CENTS
# ==========================================

Write-Host "`n[4/5] Calculating webhook amount..." -ForegroundColor Cyan

$amountDecimal = [decimal]$orderDetails.totalAmount

$amountCentsDecimal = [decimal]::Round(
    $amountDecimal * 100,
    0,
    [MidpointRounding]::AwayFromZero
)

if ($amountCentsDecimal -le 0) {
    throw "Invalid order amount: $amountCentsDecimal cents."
}

if ($amountCentsDecimal -gt [long]::MaxValue) {
    throw "Order amount exceeds supported integer range."
}

$amountCents = [long]$amountCentsDecimal

Write-Host "Order total: $amountDecimal"
Write-Host "Amount in cents: $amountCents"

# ==========================================
# STEP 5: EXECUTE WEBHOOK TEST
# ==========================================

Write-Host "`n[5/5] Executing webhook test..." -ForegroundColor Cyan

node src/scripts/test-webhook.js $orderId $amountCents

if ($LASTEXITCODE -ne 0) {
    throw "Webhook test failed with exit code $LASTEXITCODE"
}

Write-Host "`n==========================================" -ForegroundColor Green
Write-Host "ALL STEPS COMPLETED SUCCESSFULLY" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green

Write-Host "Order ID: $orderId"
Write-Host "Amount: $amountCents cents"

if (
    $RestaurantId -eq "<RESTAURANT_UUID>" -or
    $ProductId -eq "<PRODUCT_UUID>" -or
    $RestaurantId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' -or
    $ProductId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
) {
    throw "Supply real UUIDs: .\src\scripts\cmd\test.ps1 -RestaurantId '<RESTAURANT_UUID>' -ProductId '<PRODUCT_UUID>'"
}
