param([Parameter(Mandatory=$true)][string]$DatabaseName)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
if ($DatabaseName -ne 'master' -and $DatabaseName -notmatch '^MoneyTracker_gearup_[a-f0-9]{16}_(app|bot)_test$') { throw 'Unsafe LocalDB database name' }
Add-Type -AssemblyName System.Data
$connection = New-Object System.Data.SqlClient.SqlConnection("Server=(localdb)\MSSQLLocalDB;Database=$DatabaseName;Integrated Security=true;Connect Timeout=20;TrustServerCertificate=true")
$transaction = $null
try {
  $connection.Open()
  while ($null -ne ($line = [Console]::ReadLine())) {
    try {
      $request = $line | ConvertFrom-Json
      if ($request.action -eq 'begin') { $transaction = $connection.BeginTransaction(); $result = $null }
      elseif ($request.action -eq 'commit') { $transaction.Commit(); $transaction.Dispose(); $transaction = $null; $result = $null }
      elseif ($request.action -eq 'rollback') { $transaction.Rollback(); $transaction.Dispose(); $transaction = $null; $result = $null }
      else {
        $command = $connection.CreateCommand()
        $command.CommandText = $request.statement
        $command.CommandTimeout = 60
        if ($transaction) { $command.Transaction = $transaction }
        foreach ($property in $request.params.PSObject.Properties) {
          $parameter = $command.Parameters.Add('@' + $property.Name, [System.Data.SqlDbType]::NVarChar, -1)
          $value = $property.Value.value
          switch ($property.Value.kind) {
            'null' { $value = [DBNull]::Value }
            'date' { $parameter.SqlDbType = [System.Data.SqlDbType]::DateTime2; $value = [DateTime]::Parse($value).ToUniversalTime() }
            'number' { $parameter.SqlDbType = [System.Data.SqlDbType]::Int; $value = [int]$value }
            'boolean' { $parameter.SqlDbType = [System.Data.SqlDbType]::Bit; $value = [bool]$value }
          }
          $parameter.Value = $value
        }
        if ($request.action -eq 'exec') { $result = $command.ExecuteNonQuery() }
        else {
          $rows = New-Object 'System.Collections.Generic.List[object]'
          $reader = $command.ExecuteReader()
          try {
            do {
              while ($reader.Read()) {
                $row = @{}
                for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                  $value = $reader.GetValue($i)
                  if ($value -is [DBNull]) { $value = $null }
                  elseif ($value -is [DateTime]) { $value = @{ '$date' = [DateTime]::SpecifyKind($value, [DateTimeKind]::Utc).ToString('o') } }
                  elseif ($value -is [Guid]) { $value = $value.ToString().ToUpperInvariant() }
                  elseif ($value -is [Decimal]) { $value = $value.ToString([Globalization.CultureInfo]::InvariantCulture) }
                  $row[$reader.GetName($i)] = $value
                }
                $rows.Add($row)
              }
            } while ($reader.NextResult())
          } finally { $reader.Dispose() }
          $result = @($rows.ToArray())
        }
        $command.Dispose()
      }
      [Console]::WriteLine((@{ id = $request.id; result = $result } | ConvertTo-Json -Depth 20 -Compress))
    } catch {
      [Console]::WriteLine((@{ id = $request.id; error = $_.Exception.Message } | ConvertTo-Json -Depth 5 -Compress))
    }
  }
} finally {
  if ($transaction) { $transaction.Dispose() }
  $connection.Dispose()
}
