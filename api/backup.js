/* Admin-only access to the automatic data backups.
 *  GET /api/backup            -> { backups: [{ key, savedAt, date, reason, bookings }] }  (newest first)
 *  GET /api/backup?key=<key>  -> { savedAt, reason, bookings, db }  (the saved copy of the data)
 */
import { KEY_BACKUP_INDEX, storeConfig, getJSON, loadServerUsers, authenticate, noStore } from "./_lib.js";

export default async function handler(req, res) {
  noStore(res);
  const { url, token } = storeConfig();
  if (!url || !token) return res.status(500).json({ error: "Cloud storage is not configured." });
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  try {
    const users = await loadServerUsers();
    const me = authenticate(req, users);
    if (!me) return res.status(401).json({ error: "Please log in." });
    if (me.role !== "admin") return res.status(403).json({ error: "Only an administrator can open backups." });
    let index = (await getJSON(KEY_BACKUP_INDEX)) || [];
    if (!Array.isArray(index)) index = [];
    const key = new URL(req.url || "/", "http://localhost").searchParams.get("key");
    if (!key) return res.status(200).json({ backups: index });
    if (!index.some(e => e.key === key)) return res.status(404).json({ error: "Backup not found." });
    const saved = await getJSON(key);
    if (!saved) return res.status(404).json({ error: "This backup has expired." });
    return res.status(200).json(saved);
  } catch (err) {
    return res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
}
