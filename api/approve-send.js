import { readJSON, writeJSON } from '../lib/blobstore.js';
import { sendJob, tokenFor, contentFor, audienceKey, pendingOnly, toHtml } from '../lib/sendJob.js';

const SKEY = 'schedule.json', AKEY = 'audiences.json', DKEY = 'directors.json';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const page = (title, body) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;color:#1c458c"><h2 style="font-family:Georgia,serif">${title}</h2><div style="font-size:15px;line-height:1.6;color:#333">${body}</div></body>`;

/**
 * Approval page for a scheduled reminder. Linked from the day-before preview email.
 * GET  -> confirmation page with the exact email + an "Approve & send" button (POST).
 *         (GET never changes state, so email link-scanners can't auto-approve.)
 * POST -> marks the job okToSend; if it's already due, sends immediately.
 */
export default async function handler(req, res) {
  const id = (req.query && req.query.id) || '';
  const t = (req.query && req.query.t) || '';
  res.setHeader('content-type', 'text/html');
  if (!id) return res.status(403).send(page('Invalid link', 'This approval link is not valid or has expired.'));

  const all = await readJSON(SKEY, {});
  const job = all[id];
  if (!job) return res.status(404).send(page('Not found', 'That reminder no longer exists.'));
  if (job.sentAt) return res.status(200).send(page('Already sent', 'This reminder has already gone out — nothing to do.'));
  // The token is bound to the exact text that was in the job when this email was sent.
  // If the wording was edited and re-saved since (a newer preview went out), this link
  // is stale -- refuse it instead of silently releasing whatever is currently saved,
  // which might not be what was actually reviewed in this email.
  if (t !== tokenFor(id, contentFor(job))) return res.status(409).send(page('This link is out of date', 'The wording for this reminder was changed after this email was sent, so this link no longer matches it. Check your inbox for a newer approval email for this reminder, and approve that one instead.'));

  const auds = await readJSON(AKEY, {});
  const rsvps = job.onlyNonResponders ? await readJSON('rsvps.json', {}) : null;
  const count = job.kind === 'pl' ? 1 : pendingOnly(job, auds[audienceKey(job)] || [], rsvps).length;
  const who = job.kind === 'pl' ? (job.plEmail || '(no PL email)') : (count + ' attendees' + (job.onlyNonResponders ? " who haven't responded yet" : '') + ' (' + job.label + ')');

  if (req.method === 'POST') {
    job.okToSend = true;
    const today = new Date().toISOString().slice(0, 10);
    let note = 'This reminder is now <b>scheduled</b> and will send on <b>' + esc(job.sendOn) + '</b> to ' + esc(who) + '. Nothing goes out before then.';
    if (job.sendOn <= today) {
      try {
        const dirs = await readJSON(DKEY, {});
        const r = await sendJob(job, { directors: dirs, audiences: auds });
        job.sentAt = new Date().toISOString(); job.sentCount = r.sent;
        note = 'Sent now to <b>' + r.sent + '</b> recipient(s) — it was due today. ✅';
      } catch (e) { note = 'Approved, but sending failed: ' + esc(e.message) + '. It will retry on the next run.'; }
    }
    all[id] = job; await writeJSON(SKEY, all);
    return res.status(200).send(page('Approved ✓', note + '<br><br>You can close this page.'));
  }

  // GET -> confirmation page
  return res.status(200).send(page('Approve this reminder?',
    `<p><b>${esc(job.subject)}</b></p>` +
    `<p style="color:#5f6b7a">To: ${esc(who)}<br>Scheduled to send: <b>${esc(job.sendOn)}</b></p>` +
    `<div style="background:#f5f0e5;padding:14px;border-radius:10px">${toHtml(job.body)}</div>` +
    `<form method="POST" action="/api/approve-send?id=${encodeURIComponent(id)}&t=${t}">` +
    `<button type="submit" style="background:#2f9e6f;color:#fff;border:none;padding:13px 24px;border-radius:10px;font-size:16px;font-weight:700;cursor:pointer">✅ Approve &amp; send</button></form>` +
    `<p style="color:#888;font-size:13px;margin-top:16px">If you don't approve, this reminder will not be sent.</p>`));
}
