const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

function readEnvironment(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const values = {};
  for (const sourceLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    const line = sourceLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function main() {
  const config = {
    ...readEnvironment(path.resolve(process.cwd(), '.env')),
    ...process.env,
  };
  const required = ['DB_USERNAME', 'DB_PASSWORD', 'DB_NAME'];
  const missing = required.filter((key) => !config[key]);
  if (missing.length) {
    throw new Error(`Missing database configuration: ${missing.join(', ')}`);
  }

  const migrationPaths = [
    path.join(__dirname, '20260721_backend_schema_alignment.sql'),
    path.join(__dirname, '20260722_user_zone.sql'),
  ];
  const client = new Client({
    host: config.DB_HOST || 'localhost',
    port: Number(config.DB_PORT || 5432),
    user: config.DB_USERNAME,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
  });

  await client.connect();
  try {
    await client.query(
      "SELECT pg_advisory_lock(hashtext('hamui_backend_schema_alignment'))",
    );
    for (const migrationPath of migrationPaths) {
      await client.query(fs.readFileSync(migrationPath, 'utf8'));
      console.log(
        `Applied ${path.basename(migrationPath)} to ${config.DB_NAME}.`,
      );
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
