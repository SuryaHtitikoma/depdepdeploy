const crypto = require("crypto");
const { Storage } = require("@google-cloud/storage");
const { GoogleGenAI } = require("@google/genai");
const { PubSub } = require("@google-cloud/pubsub");
const { BigQuery } = require("@google-cloud/bigquery");

// Konfigurasi GCP dengan fallback aman untuk lingkungan lokal
const GCP_PROJECT_ID = process.env.GCP_PROJECT_ID || "invenkraft-gcp";
const GCP_LOCATION = process.env.GCP_LOCATION || "asia-southeast2";
const GCS_BUCKET_NAME = process.env.GCS_BUCKET_NAME || "invenkraft-invoices";
const PUBSUB_TOPIC_NAME = process.env.PUBSUB_TOPIC_NAME || "stock-events";
const BQ_DATASET_ID = process.env.BQ_DATASET_ID || "invenkraft_dw";
const BQ_TABLE_ID = process.env.BQ_TABLE_ID || "stock_movements";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

// Lazy-initialized clients agar server tetap berjalan di lokal tanpa kredensial GCP
let storageClient = null;
let genAIClient = null;
let pubsubClient = null;
let bigqueryClient = null;

function getStorageClient() {
  if (!storageClient) {
    storageClient = new Storage({ projectId: GCP_PROJECT_ID });
  }
  return storageClient;
}

function getGenAIClient() {
  if (!genAIClient) {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (apiKey) {
      genAIClient = new GoogleGenAI({ apiKey });
    } else {
      genAIClient = new GoogleGenAI({
        vertexai: true,
        project: GCP_PROJECT_ID,
        location: GCP_LOCATION,
      });
    }
  }
  return genAIClient;
}

function getPubSubClient() {
  if (!pubsubClient) {
    pubsubClient = new PubSub({ projectId: GCP_PROJECT_ID });
  }
  return pubsubClient;
}

function getBigQueryClient() {
  if (!bigqueryClient) {
    bigqueryClient = new BigQuery({ projectId: GCP_PROJECT_ID });
  }
  return bigqueryClient;
}

/**
 * 1. Upload Bukti Nota / Invoice ke Google Cloud Storage (GCS)
 * @param {Express.Multer.File} file - File buffer dari multer memoryStorage
 * @returns {Promise<string|null>} URL file di GCS atau null jika gagal
 */
async function uploadInvoiceToGCS(file) {
  try {
    if (!file || !file.buffer) {
      console.warn(
        "[GCP GCS WARNING] File buffer tidak tersedia untuk diunggah.",
      );
      return null;
    }

    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      console.warn(
        `[GCP GCS WARNING] Tipe file tidak didukung: ${file.mimetype}`,
      );
      return null;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      console.warn(
        `[GCP GCS WARNING] Ukuran file melebihi batas 10MB (${file.size} bytes).`,
      );
      return null;
    }

    const safeFilename = (file.originalname || "invoice")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .toLowerCase();
    const destination = `invoices/${Date.now()}-${safeFilename}`;

    const storage = getStorageClient();
    const bucket = storage.bucket(GCS_BUCKET_NAME);
    const gcsFile = bucket.file(destination);

    await gcsFile.save(file.buffer, {
      metadata: {
        contentType: file.mimetype,
      },
      resumable: false,
    });

    const publicUrl = `https://storage.googleapis.com/${GCS_BUCKET_NAME}/${destination}`;
    console.log(`[GCP GCS] Nota berhasil diunggah: ${publicUrl}`);
    return publicUrl;
  } catch (error) {
    console.warn(
      `[GCP GCS WARNING] Gagal mengunggah nota ke GCS (mode lokal/tanpa kredensial?): ${error.message}`,
    );
    return null;
  }
}

/**
 * 2. AI Scan Foto/PDF Nota Supplier menggunakan @google/genai (gemini-2.5-flash)
 *    Mode Hybrid: GEMINI_API_KEY (lokal) atau Vertex AI via IAM Service Account (Cloud Run)
 * @param {Buffer} fileBuffer - Buffer gambar/PDF nota
 * @param {string} mimeType - MIME type file
 * @returns {Promise<Object|null>} Data produk hasil ekstraksi AI atau null jika gagal
 */
async function scanInvoiceWithAI(fileBuffer, mimeType) {
  try {
    if (!fileBuffer || !mimeType) {
      console.warn("[GCP GENAI WARNING] Buffer atau MIME type nota kosong.");
      return null;
    }

    const ai = getGenAIClient();

    const prompt = `Anda adalah asisten AI manajemen inventaris gudang INVENKRAFT.
Ekstrak informasi barang utama dari nota/invoice pembelian supplier pada lampiran ini ke dalam format JSON ketat berikut tanpa teks tambahan:
{
  "sku": "kode SKU barang jika ada, atau buat kode ringkas yang relevan",
  "name": "nama produk/barang",
  "category": "kategori barang (misal: Elektronik, Alat Tulis Kantor, Peralatan Toko, Kemasan & Packing, Aksesoris Komputer)",
  "purchase_price": 0,
  "selling_price": 0,
  "stock": 0,
  "unit": "pcs",
  "description": "ringkasan spesifikasi barang, nama supplier, atau nomor nota"
}
Aturan:
- purchase_price, selling_price, dan stock harus berupa angka (integer/number), tanpa simbol mata uang atau titik pemisah ribuan.
- Jika harga jual tidak tertera di nota, estimasikan selling_price sekitar 20-25% di atas purchase_price.
- unit gunakan salah satu dari: pcs, unit, box, lusin, roll, pack, set.`;

    const modelsToTry = [
      ...new Set([
        process.env.GEMINI_MODEL || 'gemini-3.8-flash',
        'gemini-3.8-flash-lite',
        'gemini-3.0-flash',
      ]),
    ];

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const maxRetries = 2;
    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: [
              prompt,
              {
                inlineData: {
                  data: fileBuffer.toString("base64"),
                  mimeType,
                },
              },
            ],
            config: {
              responseMimeType: "application/json",
              temperature: 0.1,
            },
          });

          const rawText = response?.text;

          if (!rawText) {
            throw new Error(`Respons Gemini AI kosong dari model ${modelName}.`);
          }

          const cleanedJson = rawText
            .replace(/^```json\s*/i, "")
            .replace(/^```\s*/i, "")
            .replace(/\s*```$/i, "")
            .trim();

          const parsed = JSON.parse(cleanedJson);

          return {
            sku: parsed.sku ? String(parsed.sku).trim().toUpperCase() : "",
            name: parsed.name ? String(parsed.name).trim() : "",
            category: parsed.category ? String(parsed.category).trim() : "",
            purchase_price: Number(parsed.purchase_price) || 0,
            selling_price: Number(parsed.selling_price) || 0,
            stock: parseInt(parsed.stock, 10) || 0,
            unit: parsed.unit ? String(parsed.unit).trim().toLowerCase() : "pcs",
            description: parsed.description ? String(parsed.description).trim() : "",
          };
        } catch (err) {
          lastError = err;
          const status = err?.status || err?.code;
          const msg = String(err?.message || "");
          const isTransient =
            status === 503 ||
            status === 429 ||
            msg.includes("503") ||
            msg.includes("429") ||
            msg.includes("UNAVAILABLE") ||
            msg.includes("RESOURCE_EXHAUSTED");

          if (isTransient && attempt < maxRetries) {
            console.warn(
              `[GCP GENAI RETRY] Model '${modelName}' error (${status || "503/429"}), retry ke-${attempt + 1} dalam 1.5 detik...`,
            );
            await sleep(1500);
            continue;
          }

          console.warn(
            `[GCP GENAI FALLBACK] Model '${modelName}' gagal: ${msg}`,
          );
          break;
        }
      }
    }

    console.warn(
      `[GCP GENAI WARNING] Seluruh model (${modelsToTry.join(", ")}) gagal memindai nota. Error terakhir: ${lastError?.message || "Unknown error"}`,
    );
    return null;
  } catch (error) {
    console.warn(
      `[GCP GENAI WARNING] Gagal memindai nota dengan Gemini (mode lokal/tanpa kredensial?): ${error.message}`,
    );
    return null;
  }
}

/**
 * 3. Event Orchestration ke Google Cloud Pub/Sub
 * @param {string} eventType - Jenis event (PRODUCT_CREATED, PRODUCT_UPDATED, LOW_STOCK_ALERT)
 * @param {Object} payload - Payload JSON event
 * @returns {Promise<string|null>} Message ID atau null jika gagal
 */
async function publishStockEvent(eventType, payload) {
  try {
    const pubsub = getPubSubClient();
    const topic = pubsub.topic(PUBSUB_TOPIC_NAME);
    const messagePayload = {
      eventType,
      timestamp: new Date().toISOString(),
      payload,
    };

    const dataBuffer = Buffer.from(JSON.stringify(messagePayload));
    const messageId = await topic.publishMessage({ data: dataBuffer });
    console.log(
      `[GCP PUBSUB] Event '${eventType}' dipublikasikan (ID: ${messageId})`,
    );
    return messageId;
  } catch (error) {
    console.warn(
      `[GCP PUBSUB WARNING] Gagal mempublikasikan event '${eventType}': ${error.message}`,
    );
    return null;
  }
}

/**
 * 4. Streaming Insert Log Analitik ke Google BigQuery Data Warehouse
 * @param {Object} row - Data pergerakan stok
 * @returns {Promise<boolean>} true jika berhasil, false jika gagal
 */
async function logToBigQuery(row) {
  try {
    const bigquery = getBigQueryClient();
    const formattedRow = {
      event_id: row.event_id || crypto.randomUUID(),
      event_type: row.event_type || "UNKNOWN",
      sku: row.sku || "",
      product_name: row.product_name || "",
      stock_before: Number.isFinite(Number(row.stock_before))
        ? parseInt(row.stock_before, 10)
        : 0,
      stock_after: Number.isFinite(Number(row.stock_after))
        ? parseInt(row.stock_after, 10)
        : 0,
      total_value: Number.isFinite(Number(row.total_value))
        ? Number(row.total_value)
        : 0,
      invoice_url: row.invoice_url || null,
      created_at: row.created_at || new Date().toISOString(),
    };

    await bigquery
      .dataset(BQ_DATASET_ID)
      .table(BQ_TABLE_ID)
      .insert([formattedRow]);

    console.log(
      `[GCP BIGQUERY] Log '${formattedRow.event_type}' untuk SKU '${formattedRow.sku}' tercatat.`,
    );
    return true;
  } catch (error) {
    console.warn(
      `[GCP BIGQUERY WARNING] Gagal streaming insert ke BigQuery: ${error.message}`,
    );
    return false;
  }
}

module.exports = {
  uploadInvoiceToGCS,
  scanInvoiceWithAI,
  publishStockEvent,
  logToBigQuery,
};
