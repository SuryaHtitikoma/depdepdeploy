const express = require('express');
const multer = require('multer');
const router = express.Router();
const productController = require('../controllers/product.controller');
const { authenticateToken } = require('../middleware/auth');

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // Maks 10MB
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Format file tidak didukung. Gunakan JPG, PNG, WEBP, atau PDF (maks. 10MB).'));
    }
  }
});

// Seluruh route produk dilindungi oleh autentikasi JWT
router.use(authenticateToken);

// POST /api/products/scan-invoice - Upload nota ke GCS & ekstrak data dengan Vertex AI
router.post('/scan-invoice', (req, res, next) => {
  upload.single('invoice_file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.message || 'Gagal memproses file nota.'
      });
    }
    next();
  });
}, productController.scanInvoice);

// GET /api/products/stats - Ringkasan statistik inventaris
router.get('/stats', productController.getStats);

// GET /api/products - Ambil daftar produk (dengan search, filter, pagination)
router.get('/', productController.getAll);

// GET /api/products/:id - Ambil satu produk berdasarkan ID
router.get('/:id', productController.getById);

// POST /api/products - Tambah produk baru
router.post('/', productController.create);

// PUT /api/products/:id - Perbarui data produk
router.put('/:id', productController.update);

// DELETE /api/products/:id - Hapus produk
router.delete('/:id', productController.remove);

module.exports = router;
