$ErrorActionPreference = "Stop"
$base = "http://localhost:3000/api"

function Get-LoginCredentials {
  param([Parameter(Mandatory)][string]$Role)

  $email = [Environment]::GetEnvironmentVariable("${Role}_EMAIL")
  if ([string]::IsNullOrWhiteSpace($email)) {
    $email = Read-Host "$Role email"
  }

  $password = [Environment]::GetEnvironmentVariable("${Role}_PASSWORD")
  if ([string]::IsNullOrEmpty($password)) {
    $securePassword = Read-Host "$Role password" -AsSecureString
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    try {
      $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    }
    finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
  }

  return @{ email = $email; password = $password }
}

$adminCredentials = Get-LoginCredentials -Role "ADMIN"
$runId = [guid]::NewGuid().ToString("N")
$customerEmail = "t1-customer-$runId@tomato.test"
$customerPassword = [guid]::NewGuid().ToString("N")
$riderEmail = "t1-rider-$runId@tomato.test"
$riderPassword = [guid]::NewGuid().ToString("N")

$adminLoginBody = @{
  email = $adminCredentials.email
  password = $adminCredentials.password
} | ConvertTo-Json -Compress

$admin = Invoke-RestMethod -Method Post -Uri "$base/auth/login" `
  -ContentType "application/json" `
  -Body $adminLoginBody

$customerRegistrationBody = @{
  email = $customerEmail
  password = $customerPassword
} | ConvertTo-Json -Compress

$customer = Invoke-RestMethod -Method Post -Uri "$base/auth/register" `
  -ContentType "application/json" `
  -Body $customerRegistrationBody

$riderAccountBody = @{
  email = $riderEmail
  password = $riderPassword
  role = "RIDER"
  capacity = 3
} | ConvertTo-Json -Compress

$riderAccount = Invoke-RestMethod -Method Post -Uri "$base/auth/accounts" `
  -Headers @{ Authorization = "Bearer $($admin.access_token)" } `
  -ContentType "application/json" `
  -Body $riderAccountBody

$riderLoginBody = @{
  email = $riderEmail
  password = $riderPassword
} | ConvertTo-Json -Compress

$rider = Invoke-RestMethod -Method Post -Uri "$base/auth/login" `
  -ContentType "application/json" `
  -Body $riderLoginBody

if (-not $admin.access_token -or -not $customer.access_token -or -not $rider.access_token) {
  throw "Expected an access token from admin login, customer registration, and rider login."
}

Write-Host "Admin JWT: $($admin.access_token)"
Write-Host "Customer JWT: $($customer.access_token)"
Write-Host "Rider JWT: $($rider.access_token)"
Write-Host "Customer email: $customerEmail"
Write-Host "Customer password: $customerPassword"
Write-Host "Rider email: $riderEmail"
Write-Host "Rider password: $riderPassword"

$restaurantId = "3b6dd8f7-49b2-48f6-9ad2-48905ca2987b"
$productId = "21c8823a-7497-4337-8218-7df01f32e78d"

$orderBody = @{
  restaurantId = $restaurantId
  items = @(
    @{
      productId = $productId
      quantity = 1
    }
  )
} | ConvertTo-Json -Depth 5 -Compress

$headers = @{
  Authorization = "Bearer $($customer.access_token)"
  "Idempotency-Key" = [guid]::NewGuid().ToString()
}

$order = Invoke-RestMethod -Method Post -Uri "$base/orders" `
  -Headers $headers `
  -ContentType "application/json" `
  -Body $orderBody

Write-Host "Created customer: $customerEmail"
Write-Host "Created rider: $($riderAccount.id) ($riderEmail)"
$order