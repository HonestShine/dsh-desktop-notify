# Retired: legacy registration trusted a caller-supplied executable and script path.
# Use assets/protocol-broker.ps1 with the plugin's fixed paths instead.
@{ ok = $false; error = 'legacy registration is disabled' } | ConvertTo-Json -Compress
exit 1
