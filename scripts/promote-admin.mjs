import pg from 'pg';

const { Pool } = pg;
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const connectionString = process.env.DATABASE_URL;

if (!email) {
  throw new Error('ADMIN_EMAIL must be set.');
}

if (!connectionString) {
  throw new Error('DATABASE_URL must be set.');
}

const pool = new Pool({
  connectionString,
  ssl:
    process.env.DATABASE_SSL === 'true'
      ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' }
      : undefined,
});

try {
  const result = await pool.query(
    `UPDATE users
     SET role = 'admin'
     WHERE email = $1
     RETURNING id::text, name, email::text, role`,
    [email],
  );

  if (!result.rowCount) {
    throw new Error(`No registered user found for ${email}.`);
  }

  console.log(JSON.stringify(result.rows[0]));
} finally {
  await pool.end();
}
