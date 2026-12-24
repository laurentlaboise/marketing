/**
 * Copy website form submissions into the leads CRM without duplicating a
 * submission that is already linked.
 */

async function importSubmissionAsLead(db, submission) {
  if (!submission || !submission.id) return { imported: false };
  const result = await db.query(
    `INSERT INTO leads (source, name, phone, email, company, interest, status, form_submission_id)
     VALUES ('form', $1, $2, $3, $4, $5, 'new', $6)
     ON CONFLICT (form_submission_id) WHERE form_submission_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      submission.name || null,
      submission.phone || null,
      submission.email || null,
      submission.company || null,
      submission.message || null,
      submission.id,
    ]
  );
  if (result.rows.length) {
    await db.query(
      `UPDATE form_submissions
       SET status = 'in-crm', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'new'`,
      [submission.id]
    );
    return { imported: true, leadId: result.rows[0].id };
  }
  return { imported: false };
}

async function importNewSubmissions(db) {
  const pending = await db.query(
    `SELECT id, name, phone, email, company, message
     FROM form_submissions
     WHERE status = 'new'`
  );
  let imported = 0;
  for (const row of pending.rows) {
    const result = await importSubmissionAsLead(db, row);
    if (result.imported) imported += 1;
  }
  return imported;
}

module.exports = { importSubmissionAsLead, importNewSubmissions };
