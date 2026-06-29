import 'dotenv/config';

function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key] || defaultValue;
  if (value === undefined) {
    throw new Error(`Environment variable ${key} is required but missing.`);
  }
  return value;
}

export const config = {
  databaseUrl: getEnv('DATABASE_URL'),
  supabaseUrl: getEnv('SUPABASE_URL'),
  supabaseAnonKey: getEnv('SUPABASE_ANON_KEY'),
  leetcodeApiUrl: getEnv('LEETCODE_API_URL', 'https://alfa-leetcode-api.onrender.com'),
  port: parseInt(getEnv('PORT', '3000'), 10),
  jwtSecret: getEnv('JWT_SECRET'),
};
export type Config = typeof config;
