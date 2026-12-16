-- Gemini API key kept in Supabase Vault; only the database owner / service role may read it.
create or replace function public.ai_provider_key() returns text
language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'GEMINI_API_KEY' order by updated_at desc limit 1
$$;
revoke all on function public.ai_provider_key() from public, anon, authenticated;
grant execute on function public.ai_provider_key() to service_role;
