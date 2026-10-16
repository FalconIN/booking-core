// Loads .env into process.env using Node's own built-in support (available
// since Node 20.6, stable in 22+) rather than adding a "dotenv" dependency —
// BUILD.md section 3 restricts dependencies to a named allowlist and dotenv
// isn't on it. A no-op if .env doesn't exist (e.g. production, where the
// process manager injects real env vars directly).
export function loadDotEnvIfPresent(filePath = '.env') {
  try {
    process.loadEnvFile(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
