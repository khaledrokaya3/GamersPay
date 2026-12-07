import { randomUUID } from 'node:crypto';
import { Database } from '../src/db/database';

const categories = [
  ['expense.gas', 'expense', 'fuel', '#c47b2b', 'Gas', 'وقود', 10],
  ['expense.electricity', 'expense', 'zap', '#d4a017', 'Electricity', 'كهرباء', 20],
  ['expense.water', 'expense', 'droplets', '#2f80ed', 'Water', 'مياه', 30],
  ['expense.internet', 'expense', 'wifi', '#0f7a5a', 'Internet', 'إنترنت', 40],
  ['expense.food', 'expense', 'utensils', '#c4522a', 'Food', 'طعام', 50],
  ['expense.transport', 'expense', 'bus', '#3d6b8c', 'Transport', 'مواصلات', 60],
  ['expense.other', 'expense', 'circle', '#66756d', 'Other', 'أخرى', 90],
  ['income.salary', 'income', 'banknote', '#0f7a5a', 'Salary', 'راتب', 10],
  ['income.other', 'income', 'circle', '#66756d', 'Other', 'أخرى', 90],
] as const;

async function main(): Promise<void> {
  process.loadEnvFile();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is missing');
  const db = await Database.connect(databaseUrl);
  try {
    for (const [seedKey, type, icon, color, nameEn, nameAr, sortOrder] of categories) {
      await db.exec(
        `IF NOT EXISTS (SELECT 1 FROM categories WHERE seed_key = @seedKey)
         INSERT INTO categories (id, seed_key, type, icon, color, name_en, name_ar, sort_order)
         VALUES (@id, @seedKey, @type, @icon, @color, @nameEn, @nameAr, @sortOrder)`,
        { id: randomUUID(), seedKey, type, icon, color, nameEn, nameAr, sortOrder },
      );
    }
    const owners = await db.one<{ count: number }>(`SELECT COUNT(*) AS count FROM users`);
    console.log(
      `Default categories ensured. Owner accounts present: ${owners?.count ?? 0}. No password was created.`,
    );
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Seed failed');
  process.exitCode = 1;
});
