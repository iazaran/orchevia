# Load this file with a dot. It is used where a file is signed and where the
# finished installer is checked, so both ask the same question.

# Say what is wrong with the signature of a file. Nothing comes back when it is
# valid, made by this publisher and has a timestamp.
function Get-SignatureProblem([string] $File, [string] $Publisher) {
  if (-not $Publisher) { return 'cannot be checked, because no publisher was given' }
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ("$($signature.Status)" -ne 'Valid') {
    return "has no valid signature ($($signature.Status)): $($signature.StatusMessage)"
  }
  $kind = [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName
  $name = $signature.SignerCertificate.GetNameInfo($kind, $false)
  if ($name -cne $Publisher) { return "is signed by '$name', not by '$Publisher'" }
  # The certificates of the signing service live for days. Only the timestamp
  # keeps a signature valid after that.
  if (-not $signature.TimeStamperCertificate) { return 'is signed without a timestamp' }
}
