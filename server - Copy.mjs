import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

// ----------BACKUPLOCALHAMDAN-------------
// const root = path.dirname(fileURLToPath(import.meta.url));
// const host = "127.0.0.1";
// const port = Number(process.env.PORT || 4173);
// ----------BACKUPLOCALHAMDAN-------------

const root = path.dirname(fileURLToPath(import.meta.url));
const host = "0.0.0.0";
const port = Number(process.env.PORT || 4173);

// ==========================================
// DATABASE CONFIGURATION
// ==========================================

const pool = mysql.createPool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "tanahkita_db",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});

// ==========================================
// MIME TYPES
// ==========================================

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

// ==========================================
// RESPONSE HELPERS
// ==========================================

function sendJSON(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });

  res.end(JSON.stringify(data));
}

function parseProperties(value) {
  if (!value) return {};

  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return {};
  }
}

// ==========================================
// API: HEALTH CHECK
// ==========================================

async function healthCheck(res) {
  try {
    const [rows] = await pool.query(`
      SELECT
        VERSION() AS database_version,
        DATABASE() AS database_name
    `);

    const [tables] = await pool.query(`
      SELECT COUNT(*) AS total
      FROM znt_zones
    `);

    sendJSON(res, 200, {
      success: true,
      application: "TanahKita.id",
      database: {
        connected: true,
        name: rows[0].database_name,
        version: rows[0].database_version,
        total_zones: Number(tables[0].total),
      },
    });
  } catch (error) {
    sendJSON(res, 500, {
      success: false,
      message: "Database connection failed",
      error: error.message,
    });
  }
}

// ==========================================
// API: ZNT STATISTICS
// ==========================================

async function getStatistics(res) {
  try {
    const [rows] = await pool.query(`
      SELECT
        COUNT(*) AS total_zones,
        COUNT(DISTINCT district) AS total_districts,
        COUNT(geom) AS total_geometries,
        MIN(valuation_year) AS first_year,
        MAX(valuation_year) AS last_year
      FROM znt_zones
    `);

    sendJSON(res, 200, {
      success: true,
      data: rows[0],
    });
  } catch (error) {
    sendJSON(res, 500, {
      success: false,
      message: error.message,
    });
  }
}

// ==========================================
// API: GET ZNT GEOJSON
// ==========================================

async function getZNT(req, res) {
  try {
    // ----------BACKUPLOCALHAMDAN-------------
    // const params = new URL(req.url, `http://${host}:${port}`).searchParams;
    // ----------BACKUPLOCALHAMDAN-------------

    const params = new URL(req.url, `http://${req.headers.host}`).searchParams;

    const conditions = [];
    const values = [];

    const year = params.get("year");
    const district = params.get("district");
    const usageType = params.get("usage_type");
    const zoneNumber = params.get("zone_number");

    if (year) {
      conditions.push("valuation_year = ?");
      values.push(Number(year));
    }

    if (district) {
      conditions.push("district = ?");
      values.push(district);
    }

    if (usageType) {
      conditions.push("usage_type = ?");
      values.push(usageType);
    }

    if (zoneNumber) {
      conditions.push("zone_number = ?");
      values.push(Number(zoneNumber));
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const limit = Math.min(
      Math.max(Number(params.get("limit")) || 1000, 1),
      2000,
    );

    const offset = Math.max(Number(params.get("offset")) || 0, 0);

    const [rows] = await pool.query(
      `
      SELECT
        id,
        province,
        district,
        valuation_year,
        zone_number,
        usage_type,
        price_text,
        area_m2,
        properties,
        ST_AsGeoJSON(geom, 6) AS geometry
      FROM znt_zones
      ${where}
      ORDER BY id ASC
      LIMIT ? OFFSET ?
    `,
      [...values, limit, offset],
    );

    const features = rows
      .map((row) => ({
        type: "Feature",
        id: row.id,
        geometry: row.geometry ? JSON.parse(row.geometry) : null,
        properties: {
          ...parseProperties(row.properties),
          id: row.id,
          province: row.province,
          district: row.district,
          valuation_year: row.valuation_year,
          zone_number: row.zone_number,
          usage_type: row.usage_type,
          price_text: row.price_text,
          area_m2: Number(row.area_m2),
        },
      }))
      .filter((feature) => feature.geometry !== null);

    sendJSON(res, 200, {
      type: "FeatureCollection",
      success: true,
      count: features.length,
      limit,
      offset,
      features,
    });
  } catch (error) {
    console.error("ZNT API Error:", error);

    sendJSON(res, 500, {
      success: false,
      message: "Failed to retrieve ZNT data",
      error: error.message,
    });
  }
}

// ==========================================
// API: GET SINGLE ZNT DETAIL
// ==========================================

async function getZNTDetail(id, res) {
  try {
    const [rows] = await pool.execute(
      `
      SELECT
        id,
        province,
        district,
        valuation_year,
        zone_number,
        usage_type,
        price_text,
        area_m2,
        properties,
        ST_AsGeoJSON(geom, 6) AS geometry
      FROM znt_zones
      WHERE id = ?
      LIMIT 1
    `,
      [id],
    );

    if (!rows.length) {
      sendJSON(res, 404, {
        success: false,
        message: "ZNT zone not found",
      });
      return;
    }

    const row = rows[0];

    sendJSON(res, 200, {
      success: true,
      data: {
        ...row,
        properties: parseProperties(row.properties),
        geometry: row.geometry ? JSON.parse(row.geometry) : null,
      },
    });
  } catch (error) {
    sendJSON(res, 500, {
      success: false,
      message: error.message,
    });
  }
}

// ==========================================
// STATIC FILE SERVER + API ROUTER
// ==========================================

const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, `http://${req.headers.host}`).pathname,
    );

    // API ROUTES
    if (pathname === "/api/health" && req.method === "GET") {
      await healthCheck(res);
      return;
    }

    if (pathname === "/api/znt/stats" && req.method === "GET") {
      await getStatistics(res);
      return;
    }

    if (pathname === "/api/znt" && req.method === "GET") {
      await getZNT(req, res);
      return;
    }

    const detailMatch = pathname.match(/^\/api\/znt\/(\d+)$/);

    if (detailMatch && req.method === "GET") {
      await getZNTDetail(Number(detailMatch[1]), res);
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJSON(res, 404, {
        success: false,
        message: "API endpoint not found",
      });
      return;
    }

    // STATIC FILE SERVER
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end("Method Not Allowed");
      return;
    }

    const requested = pathname === "/" ? "/index.html" : pathname;

    const filePath = path.resolve(root, `.${requested}`);

    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    const info = await stat(filePath);

    if (!info.isFile()) {
      throw new Error("Not a file");
    }

    const data = await readFile(filePath);

    res.writeHead(200, {
      "Content-Type":
        mime[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });

    res.end(req.method === "HEAD" ? undefined : data);
  } catch (error) {
    console.error("Server Error:", error.message);

    if (!res.headersSent) {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("404 - File not found");
    }
  }
});

// ==========================================
// START SERVER
// ==========================================

// ----------BACKUPLOCALHAMDAN-------------
// server.listen(port, host, () => {
//   console.log("\n======================================");
//   console.log("       TANAHKITA.ID LOCAL SERVER");
//   console.log("======================================");
//   console.log(`Frontend : http://${host}:${port}`);
//   console.log(`API      : http://${host}:${port}/api`);
//   console.log(`Database : tanahkita_db`);
//   console.log("======================================");
//   console.log("Tekan Ctrl + C untuk menghentikan server.\n");
// });
// ----------BACKUPLOCALHAMDAN-------------

server.listen(port, host, () => {
  console.log("\n======================================");
  console.log("       TANAHKITA.ID LOCAL SERVER");
  console.log("======================================");
  console.log(`Local    : http://localhost:${port}`);
  console.log(`Network  : http://192.168.18.113:${port}`);
  console.log(`API      : http://localhost:${port}/api`);
  console.log(`Database : tanahkita_db`);
  console.log("======================================");
  console.log("Tekan Ctrl + C untuk menghentikan server.\n");
});
