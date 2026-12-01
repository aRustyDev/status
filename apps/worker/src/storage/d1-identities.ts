export type Role = 'viewer' | 'operator' | 'admin'
export type User = { id: string; issuer: string; subject: string; email: string; role: Role; version: number }

export async function findOrCreateIdentity(
  db: D1Database,
  identity: { issuer: string; subject: string; email: string },
  newId: string,
): Promise<User> {
  const { issuer, subject, email } = identity
  await db.prepare('INSERT INTO users (id, issuer, subject, email) VALUES (?, ?, ?, ?) ON CONFLICT(issuer, subject) DO UPDATE SET email=excluded.email').bind(newId, issuer, subject, email).run()
  const user = await db.prepare('SELECT * FROM users WHERE issuer=? AND subject=?').bind(issuer, subject).first<User>()
  if (!user) throw new Error('User lookup failed')
  return user
}
