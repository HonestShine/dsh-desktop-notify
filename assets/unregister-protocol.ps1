# Retired: wildcard ownership checks must never delete protocol registrations.
# Use assets/protocol-broker.ps1 -Action unregister with the exact generation.
@{ ok = $false; removed = $false; error = 'legacy unregistration is disabled' } | ConvertTo-Json -Compress
exit 1
