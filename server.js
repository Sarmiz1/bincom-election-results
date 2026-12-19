const fs = require("fs");
const path = require("path");
const express = require("express");
const { Pool } = require("pg");

const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const STATE_ID = 25; // Delta

app.use(express.json());
const pages = ["index.html", "q1.html", "q2.html", "q3.html", "style.css", "app.js"];
pages.forEach((f) => {
  const route = f === "index.html" ? ["/", "/index.html"] : "/" + f;
  app.get(route, (req, res) => res.sendFile(path.join(__dirname, f)));
});

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

// load the database on first run if it is empty
async function setupDb() {
  const { rows } = await pool.query("SELECT to_regclass('public.polling_unit') AS t");
  if (!rows[0].t) {
    console.log("Loading bincom_test data...");
    await pool.query(fs.readFileSync(path.join(__dirname, "bincom_pg.sql"), "utf8"));
  }
}

app.get("/api/lgas", wrap(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT lga_id, lga_name FROM lga WHERE state_id = $1 ORDER BY lga_name",
    [STATE_ID]
  );
  res.json(rows);
}));

app.get("/api/wards", wrap(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT uniqueid, ward_name FROM ward WHERE lga_id = $1 ORDER BY ward_name",
    [Number(req.query.lga_id)]
  );
  res.json(rows);
}));

app.get("/api/polling-units", wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT uniqueid, polling_unit_name, polling_unit_number
       FROM polling_unit WHERE uniquewardid = $1
      ORDER BY polling_unit_name`,
    [Number(req.query.ward)]
  );
  res.json(rows);
}));

app.get("/api/parties", wrap(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT LEFT(partyid, 4) AS abbr, partyname AS name FROM party ORDER BY id"
  );
  res.json(rows);
}));

// Question 1: result of one polling unit
app.get("/api/polling-unit/:id/result", wrap(async (req, res) => {
  const id = Number(req.params.id);
  const info = await pool.query(
    `SELECT p.polling_unit_name, p.polling_unit_number, w.ward_name, l.lga_name
       FROM polling_unit p
       LEFT JOIN ward w ON w.uniqueid = p.uniquewardid
       LEFT JOIN lga l ON l.lga_id = p.lga_id
      WHERE p.uniqueid = $1`,
    [id]
  );
  if (!info.rows.length) return res.status(404).json({ error: "Polling unit not found." });
  const results = await pool.query(
    `SELECT party_abbreviation AS party, party_score AS score
       FROM announced_pu_results
      WHERE polling_unit_uniqueid = $1
      ORDER BY result_id`,
    [String(id)]
  );
  res.json({ unit: info.rows[0], results: results.rows });
}));

// Question 2: summed result of every polling unit under an LGA
app.get("/api/lga/:id/result", wrap(async (req, res) => {
  const id = Number(req.params.id);
  const totals = await pool.query(
    `SELECT r.party_abbreviation AS party, SUM(r.party_score)::int AS score
       FROM announced_pu_results r
       JOIN polling_unit p ON p.uniqueid::varchar = r.polling_unit_uniqueid
      WHERE p.lga_id = $1
      GROUP BY r.party_abbreviation
      ORDER BY score DESC`,
    [id]
  );
  const counts = await pool.query(
    `SELECT COUNT(*)::int AS units,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM announced_pu_results r
               WHERE r.polling_unit_uniqueid = p.uniqueid::varchar))::int AS with_results
       FROM polling_unit p WHERE p.lga_id = $1`,
    [id]
  );
  res.json({ results: totals.rows, ...counts.rows[0] });
}));

// Question 3: store results for a new polling unit
app.post("/api/polling-units", wrap(async (req, res) => {
  const { lga_id, ward, name, entered_by, scores } = req.body || {};
  const parties = (await pool.query("SELECT LEFT(partyid, 4) AS abbr FROM party ORDER BY id")).rows;

  if (!lga_id || !ward || !String(name || "").trim() || !String(entered_by || "").trim())
    return res.status(400).json({ error: "Please fill in every field." });
  for (const { abbr } of parties) {
    const n = scores && scores[abbr];
    if (!Number.isInteger(n) || n < 0)
      return res.status(400).json({ error: `Enter a valid score for ${abbr}.` });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const w = await client.query("SELECT ward_id FROM ward WHERE uniqueid = $1 AND lga_id = $2", [ward, lga_id]);
    if (!w.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "That ward does not belong to the chosen local government." });
    }
    const next = await client.query(
      "SELECT COALESCE(MAX(polling_unit_id), 0) + 1 AS n FROM polling_unit WHERE uniquewardid = $1",
      [ward]
    );
    const num = `DT${String(lga_id).padStart(2, "0")}${String(w.rows[0].ward_id).padStart(2, "0")}${String(next.rows[0].n).padStart(3, "0")}`;
    const ip = req.headers["x-forwarded-for"]?.split(",")[0] || req.socket.remoteAddress;
    const pu = await client.query(
      `INSERT INTO polling_unit
         (polling_unit_id, ward_id, lga_id, uniquewardid, polling_unit_number, polling_unit_name, entered_by_user, date_entered, user_ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8) RETURNING uniqueid`,
      [next.rows[0].n, w.rows[0].ward_id, lga_id, ward, num, name.trim(), entered_by.trim(), ip]
    );
    const uid = pu.rows[0].uniqueid;
    for (const { abbr } of parties) {
      await client.query(
        `INSERT INTO announced_pu_results
           (polling_unit_uniqueid, party_abbreviation, party_score, entered_by_user, date_entered, user_ip_address)
         VALUES ($1, $2, $3, $4, NOW(), $5)`,
        [String(uid), abbr, scores[abbr], entered_by.trim(), ip]
      );
    }
    await client.query("COMMIT");
    res.json({ uniqueid: uid, polling_unit_number: num });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}));

const port = process.env.PORT || 3000;
setupDb()
  .then(() => app.listen(port, () => console.log(`Running on port ${port}`)))
  .catch((err) => { console.error(err); process.exit(1); });
