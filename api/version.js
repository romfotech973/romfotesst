/* Reports which version of the portal is live, so open pages on every
 * device can reload themselves after a new deploy. No data is involved. */
export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const version = process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_URL || "dev";
  res.status(200).json({ version });
}
