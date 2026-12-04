import { defineConfig } from 'drizzle-kit'

// Generates forward-only SQL migrations into drizzle/ (PLAN.md §8). Never `push`.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/server/db/schema.ts',
  out: './drizzle',
})
