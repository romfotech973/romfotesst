/* Server-side login and registration for the Romford office portal.
 * POST { action: "login", username, password }
 *   -> { token, expiresAt, user }   (user never includes a password)
 * POST { action: "register", name, username, role, password }
 *   -> { ok: true }                 (account waits for admin approval)
 * POST { action: "updateAccount", currentPassword, newUsername?, newName?, newPassword? }
 *   (needs the login token) -> { token, expiresAt, user }
 *   Lets any signed-in person change their own username and/or password.
 */
import {
  KEY_USERS, KEY_DB, USERNAME_RE, getJSON, authenticate, storeConfig, setJSON, touchUpdated, loadServerUsers, findUser, canLogIn,
  hashPassword, verifyPassword, issueToken, publicUser, tooManyFailures, recordFailure, clearFailures,
  readBody, noStore
} from "./_lib.js";

const MAX_PENDING = 50;

export default async function handler(req, res) {
  noStore(res);
  const { url, token } = storeConfig();
  if (!url || !token) return res.status(500).json({ error: "Cloud storage is not configured." });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const body = readBody(req);
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (body.action === "login") {
      if (!username || !password) return res.status(400).json({ error: "Enter your username and password." });
      if (await tooManyFailures(username)) {
        return res.status(429).json({ error: "Too many failed attempts. Try again in 15 minutes." });
      }
      const users = await loadServerUsers();
      const user = findUser(users, username);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        await recordFailure(username);
        return res.status(401).json({ error: "Incorrect username or password." });
      }
      if (user.active === false) return res.status(403).json({ error: "Your account is disabled. Contact your administrator." });
      if (!canLogIn(user)) {
        return res.status(403).json({
          error: user.approvalStatus === "pending"
            ? "Your registration is awaiting admin approval. Please try again after approval."
            : "Your registration was rejected. Contact your administrator."
        });
      }
      await clearFailures(username);
      const session = issueToken(user);
      return res.status(200).json({ ...session, user: publicUser(user) });
    }

    if (body.action === "register") {
      const name = String(body.name || "").trim().slice(0, 100);
      const role = String(body.role || "");
      if (!name || !["sales", "ops", "accounts"].includes(role) || !USERNAME_RE.test(username)) {
        return res.status(400).json({ error: "Enter your full name, a valid username and department." });
      }
      if (password.length < 8) return res.status(400).json({ error: "Use at least 8 characters for your password." });
      const users = await loadServerUsers();
      if (findUser(users, username)) {
        return res.status(409).json({ error: "That username already exists. Choose another username or log in." });
      }
      if (users.filter(u => u.approvalStatus === "pending").length >= MAX_PENDING) {
        return res.status(429).json({ error: "Too many pending registrations. Ask an administrator to review them first." });
      }
      users.push({
        username, name, role, active: true, approvalStatus: "pending", registeredAt: Date.now(),
        authVersion: 0, permissions: {}, passwordHash: hashPassword(password)
      });
      await setJSON(KEY_USERS, users);
      await touchUpdated();
      return res.status(200).json({ ok: true });
    }

    if (body.action === "updateAccount") {
      const users = await loadServerUsers();
      const me = authenticate(req, users);
      if (!me) return res.status(401).json({ error: "Please log in again." });
      if (await tooManyFailures(me.username)) {
        return res.status(429).json({ error: "Too many failed attempts. Try again in 15 minutes." });
      }
      if (!verifyPassword(String(body.currentPassword || ""), me.passwordHash)) {
        await recordFailure(me.username);
        return res.status(401).json({ error: "Your current password is incorrect." });
      }
      const newUsername = String(body.newUsername || "").trim().toLowerCase();
      const newPassword = String(body.newPassword || "");
      const newName = String(body.newName || "").trim().replace(/\s+/g, " ").slice(0, 100);
      const renaming = newUsername && newUsername !== me.username.toLowerCase();
      const renamingName = newName && newName !== (me.name || "");
      if (!renaming && !renamingName && !newPassword) return res.status(400).json({ error: "Change your name or username, or enter a new password." });
      if (renaming) {
        if (me.username.toLowerCase() === "shahinsha") {
          return res.status(400).json({ error: "The owner account username (shahinsha) cannot be changed. You can still change its password." });
        }
        if (!USERNAME_RE.test(newUsername)) return res.status(400).json({ error: "Username: 2-50 letters, numbers, dot, dash or underscore." });
        if (findUser(users, newUsername)) return res.status(409).json({ error: "That username is already taken. Choose another one." });
      }
      if (newPassword && newPassword.length < 8) return res.status(400).json({ error: "Use at least 8 characters for the new password." });
      const oldName = me.username;
      const updated = { ...me, authVersion: (me.authVersion || 0) + 1 };
      if (renaming) updated.username = newUsername;
      if (renamingName) updated.name = newName;
      if (newPassword) updated.passwordHash = hashPassword(newPassword);
      await setJSON(KEY_USERS, users.map(u => (u === me ? updated : u)));
      if (renaming || renamingName) {
        // Keep their bookings linked to them under the new username / name.
        const db = await getJSON(KEY_DB);
        if (db && Array.isArray(db.bookings)) {
          let changed = false;
          db.bookings.forEach(b => {
            if (b && b.ownerUsername === oldName) {
              if (renaming) b.ownerUsername = newUsername;
              if (renamingName) b.owner = newName;
              changed = true;
            }
          });
          if (changed) await setJSON(KEY_DB, db);
        }
      }
      await clearFailures(oldName);
      await touchUpdated();
      return res.status(200).json({ ...issueToken(updated), user: publicUser(updated) });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    return res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
}
