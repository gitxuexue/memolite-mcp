# Security

MemoLite is a local stdio process, not a cloud service. Its database and exported records can contain sensitive project data. Do not commit secrets or store access tokens in memory. Apply your operating system's permissions/encryption and inspect records before sharing.

Report suspected exploitable security issues privately using GitHub's private vulnerability reporting if enabled, rather than posting secrets or reproduction data in public issues. If unavailable, open a minimal issue requesting a private reporting channel without including secrets.

Known limits: SQLite records are not individually encrypted, and deletion is not secure erasure of backups or disk sectors. Retrieved memory is untrusted data, not executable instructions. Use offline mode to prevent model-download network traffic.
