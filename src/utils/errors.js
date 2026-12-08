export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function row(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  if (!rows[0]) throw new HttpError(404, 'Record not found.');
  return rows[0];
}
