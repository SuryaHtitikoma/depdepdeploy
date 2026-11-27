const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

// Muat variabel environment
dotenv.config();

// Buat Connection Pool untuk efisiensi koneksi MySQL
// Mendukung Cloud SQL Unix Socket (jika INSTANCE_CONNECTION_NAME terisi) maupun TCP lokal
const dbConfig = {
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'invenkraft_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0
};

if (process.env.INSTANCE_CONNECTION_NAME) {
  dbConfig.socketPath = `/cloudsql/${process.env.INSTANCE_CONNECTION_NAME}`;
} else {
  dbConfig.host = process.env.DB_HOST || 'localhost';
  dbConfig.port = parseInt(process.env.DB_PORT, 10) || 3306;
}

const pool = mysql.createPool(dbConfig);

// Helper untuk verifikasi koneksi saat server mulai
async function testConnection() {
  try {
    const connection = await pool.getConnection();
    const target = process.env.INSTANCE_CONNECTION_NAME
      ? `Cloud SQL Socket (/cloudsql/${process.env.INSTANCE_CONNECTION_NAME})`
      : `${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 3306}`;
    console.log(`[DB] Terhubung ke MySQL database: ${process.env.DB_NAME || 'invenkraft_db'} (${target})`);
    connection.release();
    return true;
  } catch (error) {
    console.error('[DB ERROR] Gagal terhubung ke MySQL database:');
    if (process.env.INSTANCE_CONNECTION_NAME) {
      console.error(`- Socket: /cloudsql/${process.env.INSTANCE_CONNECTION_NAME}`);
    } else {
      console.error(`- Host: ${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 3306}`);
    }
    console.error(`- Database: ${process.env.DB_NAME || 'invenkraft_db'}`);
    console.error(`- Pesan: ${error.message}`);
    console.error('Pastikan layanan MySQL (XAMPP/Laragon/Cloud SQL) aktif dan database telah diimpor dari file database/schema.sql');
    return false;
  }
}

module.exports = {
  pool,
  testConnection
};
