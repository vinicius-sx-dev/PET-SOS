import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma.js';

async function main() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME, ADMIN_PHONE } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12 || !ADMIN_NAME || !ADMIN_PHONE) {
    throw new Error('Configure ADMIN_EMAIL, ADMIN_PASSWORD (12+ caracteres), ADMIN_NAME e ADMIN_PHONE no ambiente antes de executar.');
  }
  const email = ADMIN_EMAIL.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 12);
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new Error('Esse e-mail já possui uma conta. Nenhuma alteração foi feita.');
  const user = await prisma.user.create({ data: { email, passwordHash, role: 'OWNER' } });
  await prisma.customer.create({ data: { name: ADMIN_NAME, phone: ADMIN_PHONE, userId: user.id } });
  console.info(`Administrador criado: ${email}`);
}
main().finally(() => prisma.$disconnect());
