/// <reference types="vite/client" />

import { createClient } from '@supabase/supabase-js';

// The server (api/shift-push.ts) uses this file too, and has no import.meta.env.
const env: any = import.meta.env ?? (globalThis as any).process?.env;
const supabaseUrl = env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY as string;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
